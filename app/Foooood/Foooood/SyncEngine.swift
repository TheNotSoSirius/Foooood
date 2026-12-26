//
//  SyncEngine.swift
//  Foooood
//
//  Sync between the owner's iPhone and Mac through Foooood's own server (no iCloud needed).
//
//  - A sync key (32 random bytes) lives in this device's Keychain. From it come: a token the server knows the
//    owner by (it stores only a hash of it), a key that encrypts every record (AES-GCM) before it leaves the device,
//    and a key that turns record ids into opaque ids. The server can't read anything.
//  - Each shopping item, At Home item, kept recipe and setting is one record. The engine remembers what it last
//    synced (a hash per record); anything that changed since is sent, and anything that disappeared is sent as
//    deleted. The newest change wins, item by item. Spending and used/tossed logs are merged, not replaced.
//  - Runs when the app opens, a few seconds after changes, and every 45 seconds while the app is open.
//

import CryptoKit
import Foundation
import Observation
import Security
import SwiftData
#if os(iOS)
import UIKit
#endif

extension Notification.Name {
    /// Settings changed by a sync: favorites and preferences reload.
    static let fooooodSettingsSynced = Notification.Name("fooooodSettingsSynced")
}

@Observable
final class SyncEngine {
    static let shared = SyncEngine()

    enum Status: Equatable {
        case off
        case idle
        case syncing
        case failed(String)
    }

    private(set) var status: Status = SyncKey.load() == nil ? .off : .idle
    private(set) var lastSync: Date? = UserDefaults.standard.object(forKey: "syncLastAt") as? Date
    @ObservationIgnored private let api = APIClient()
    @ObservationIgnored private var running = false
    @ObservationIgnored private var dedupedThisLaunch = false

    var isOn: Bool { status != .off }

    // MARK: Turning it on and off

    /// A new key for the first device. Returns it for showing / sending to the other device.
    func startNew() -> String {
        let key = SyncKey.generate()
        SyncKey.save(key)
        SyncState.reset()
        status = .idle
        return key
    }

    /// The key from the other device. False if it isn't a valid key.
    func join(_ text: String) -> Bool {
        guard let key = SyncKey.parse(text) else { return false }
        SyncKey.save(key)
        SyncState.reset()
        status = .idle
        return true
    }

    /// This device stops syncing; its data stays.
    func turnOff() {
        SyncKey.delete()
        SyncState.reset()
        status = .off
    }

    var keyText: String? { SyncKey.load() }

    // MARK: Sync

    func sync(_ context: ModelContext) async {
        guard let keyText = SyncKey.load(), let keys = SyncKeys(keyText), !running else { return }
        running = true
        status = .syncing
        defer { running = false }
        do {
            try await run(context, keys)
            lastSync = .now
            UserDefaults.standard.set(lastSync, forKey: "syncLastAt")
            status = .idle
        } catch {
            status = .failed(error.localizedDescription)
        }
    }

    private func run(_ context: ModelContext, _ keys: SyncKeys) async throws {
        if !dedupedThisLaunch { Self.fixDuplicateIDs(context); dedupedThisLaunch = true }
        // The user's own edits are stored before anything else, so undoing a failed sync can't undo them.
        if context.hasChanges { try context.save() }
        var state = SyncState.load()

        // 1. What changed here since the last sync (each change keeps the time it was first noticed).
        // A device joining for the first time: its settings count as the oldest, so the ones already synced
        // (favorites, preferences) win over its defaults. Its list, At Home and recipes are simply combined.
        let here = try Self.snapshot(context, keys)
        if Self.storeWasLost(state, here) { state = SyncState() }
        let joining = state.cursor == 0 && state.synced.isEmpty
        Self.noteChanges(&state, here, joining: joining)
        // Kept even if the server can't be reached: an edit made offline on Monday must not be dated Thursday.
        try state.save()

        // 2. Fetch what the other device sent. A local change that's newer wins over it.
        var appliedSettings = false
        var appliedInventory = false
        var more = true
        while more {
            let page = try await api.syncPull(token: keys.token, since: state.cursor)
            // Anything edited here while waiting counts as a change too, so it isn't overwritten below.
            if !page.records.isEmpty { try Self.noteChanges(&state, Self.snapshot(context, keys), joining: joining) }
            for remote in page.records {
                if let dirty = state.dirtyAt[remote.id], dirty > remote.updatedAt { continue }
                if remote.deleted {
                    if let known = state.synced[remote.id] { try Self.delete(kind: known.kind, localID: known.localID, context) }
                    state.synced[remote.id] = nil
                    state.settle(remote.id)
                    continue
                }
                guard let payload = remote.payload, let json = keys.open(payload),
                      let localID = try Self.apply(kind: remote.kind, json: json, context) else { continue }
                if remote.kind == "setting" { appliedSettings = true }
                if remote.kind == "inventory" { appliedInventory = true }
                state.synced[remote.id] = .init(kind: remote.kind, localID: localID, hash: SyncKeys.hash(json))
                state.settle(remote.id)
            }
            state.cursor = page.seq
            more = page.more
        }
        Self.mergeDuplicateListItems(context)
        if appliedInventory { context.mergeSameDayInventory() }
        do {
            if context.hasChanges { try context.save() }
        } catch {
            context.rollback() // not stored: the next sync fetches these again
            throw error
        }
        try state.save()
        if appliedSettings { NotificationCenter.default.post(name: .fooooodSettingsSynced, object: nil) }

        // 3. Send this device's changes (a merge may have changed something again, so look once more).
        let local = try Self.snapshot(context, keys)
        Self.noteChanges(&state, local, joining: false)
        let pending = state.dirtyAt.sorted { $0.value < $1.value }
        for batch in stride(from: 0, to: pending.count, by: 400).map({ Array(pending[$0..<min($0 + 400, pending.count)]) }) {
            var changes: [SyncChange] = []
            for (sid, at) in batch {
                if let record = local[sid] {
                    guard let sealed = keys.seal(record.json) else { continue }
                    changes.append(SyncChange(kind: record.kind, id: sid, updatedAt: at, deleted: false, payload: sealed))
                } else if let known = state.synced[sid] {
                    changes.append(SyncChange(kind: known.kind, id: sid, updatedAt: at, deleted: true, payload: nil))
                }
            }
            _ = try await api.syncPush(token: keys.token, changes: changes)
            for (sid, _) in batch {
                if let record = local[sid] {
                    state.synced[sid] = .init(kind: record.kind, localID: record.localID, hash: record.hash)
                } else {
                    state.synced[sid] = nil
                }
                state.settle(sid)
            }
            try state.save()
        }
        try state.save()
    }

    /// The list, At Home and saved recipes all gone at once: this device lost its data, nobody cleared it (that's one
    /// screen at a time). It starts over and fetches everything again instead of deleting it for the whole household.
    private static func storeWasLost(_ state: SyncState, _ local: [String: LocalRecord]) -> Bool {
        guard !local.values.contains(where: { $0.kind != "setting" }) else { return false }
        let gone = state.synced.filter { $0.value.kind != "setting" && state.dirtyAt[$0.key] == nil }
        return gone.count >= 5 && Set(gone.values.map(\.kind)).count >= 2
    }

    /// Marks what changed here since the last sync, with the time it was noticed (again, if it was edited since).
    private static func noteChanges(_ state: inout SyncState, _ local: [String: LocalRecord], joining: Bool) {
        let now = Int64(Date.now.timeIntervalSince1970 * 1000)
        for (sid, record) in local where state.synced[sid]?.hash != record.hash {
            state.mark(sid, hash: record.hash, at: joining && record.kind == "setting" ? 1_600_000_000_000 : now)
        }
        for sid in state.synced.keys where local[sid] == nil { state.mark(sid, hash: "deleted", at: now) }
    }

    // MARK: Records

    struct LocalRecord {
        let kind: String
        let localID: String
        let json: Data
        let hash: String
    }

    private struct ShoppingRecord: Codable {
        let syncID, key, name: String
        let amounts: [ShoppingAmount]
        let haveIt, bought: Bool
        let recipes: [String]
        let addedAt: Date
    }

    private struct InventoryRecord: Codable {
        let syncID, key, name: String
        let boughtAt: Date
        let useWithinDays: Int?
        let storage, tip: String?
        let addedAt: Date
        let remaining: Double
    }

    private struct KeptRecord: Codable {
        let videoID: String
        let snapshot: Data
        let snapshotAt: Date
        let savedAt: Date?
        let cookedDates: [Date]
        let plannedFor: Date?
        /// "lunch" or nil (dinner). Optional, so records from before 2026-12-22 still read.
        var plannedMeal: String? = nil
    }

    private struct SettingRecord: Codable {
        let key: String
        /// The UserDefaults value as JSON (Data values as {"$data": base64}).
        let json: String
    }

    /// Settings that follow the owner between devices (not per-device things like which list view is open).
    static let settingKeys = ["favoriteChannelIDs", "topChannelID", "topChannelName", "prefs.maxMinutes", "prefs.dislikes", "prefs.regions",
                              "shelfLifeDays", "storeSections", "spendLog", "spendRemoved", "pantryLog", "extraStopThreshold", "pickHistory", "staples", "tossedClearedAt", "mealNotes"]

    private static let encoder: JSONEncoder = {
        let e = JSONEncoder()
        e.outputFormatting = [.sortedKeys]
        e.dateEncodingStrategy = .millisecondsSince1970
        return e
    }()

    private static let decoder: JSONDecoder = {
        let d = JSONDecoder()
        d.dateDecodingStrategy = .millisecondsSince1970
        return d
    }()

    private static func record(_ kind: String, _ localID: String, _ value: some Encodable, _ keys: SyncKeys) throws -> (String, LocalRecord) {
        let json = try encoder.encode(value)
        return (keys.serverID(kind, localID), LocalRecord(kind: kind, localID: localID, json: json, hash: SyncKeys.hash(json)))
    }

    /// Everything here now. Throws if any of it can't be read: a record left out would look deleted, and the deletion
    /// would go to every device.
    static func snapshot(_ context: ModelContext, _ keys: SyncKeys) throws -> [String: LocalRecord] {
        var out: [String: LocalRecord] = [:]
        for i in try context.fetch(FetchDescriptor<ShoppingItem>()) {
            let (sid, r) = try record("shopping", i.syncID, ShoppingRecord(syncID: i.syncID, key: i.key, name: i.name, amounts: i.amounts,
                haveIt: i.haveIt, bought: i.bought, recipes: i.recipes, addedAt: i.addedAt), keys)
            out[sid] = r
        }
        for i in try context.fetch(FetchDescriptor<InventoryItem>()) {
            let (sid, r) = try record("inventory", i.syncID, InventoryRecord(syncID: i.syncID, key: i.key, name: i.name, boughtAt: i.boughtAt,
                useWithinDays: i.useWithinDays, storage: i.storage, tip: i.tip, addedAt: i.addedAt, remaining: i.remaining), keys)
            out[sid] = r
        }
        for k in try context.fetch(FetchDescriptor<KeptRecipe>()) {
            let (sid, r) = try record("kept", k.videoID, KeptRecord(videoID: k.videoID, snapshot: k.snapshot, snapshotAt: k.snapshotAt,
                savedAt: k.savedAt, cookedDates: k.cookedDates.sorted(), plannedFor: k.plannedFor, plannedMeal: k.plannedMeal), keys)
            out[sid] = r
        }
        for key in settingKeys {
            guard let value = UserDefaults.standard.object(forKey: key) else { continue }
            let data = try JSONSerialization.data(withJSONObject: ["v": SettingValue.toJSON(value)], options: [.sortedKeys])
            let json = String(decoding: data, as: UTF8.self)
            let (sid, r) = try record("setting", key, SettingRecord(key: key, json: json), keys)
            out[sid] = r
        }
        return out
    }

    /// Writes a record from the other device here. Returns its local id.
    private static func apply(kind: String, json: Data, _ context: ModelContext) throws -> String? {
        switch kind {
        case "shopping":
            guard let r = try? decoder.decode(ShoppingRecord.self, from: json) else { return nil }
            let id = r.syncID
            let item = try context.fetch(FetchDescriptor<ShoppingItem>(predicate: #Predicate { $0.syncID == id })).first
                ?? { let n = ShoppingItem(key: r.key, name: r.name); n.syncID = id; context.insert(n); return n }()
            item.key = r.key; item.name = r.name; item.amounts = r.amounts; item.haveIt = r.haveIt
            item.bought = r.bought; item.recipes = r.recipes; item.addedAt = r.addedAt
            return id
        case "inventory":
            guard let r = try? decoder.decode(InventoryRecord.self, from: json) else { return nil }
            let id = r.syncID
            let item = try context.fetch(FetchDescriptor<InventoryItem>(predicate: #Predicate { $0.syncID == id })).first
                ?? { let n = InventoryItem(key: r.key, name: r.name); n.syncID = id; context.insert(n); return n }()
            item.key = r.key; item.name = r.name; item.boughtAt = r.boughtAt; item.useWithinDays = r.useWithinDays
            item.storage = r.storage; item.tip = r.tip; item.addedAt = r.addedAt; item.remaining = r.remaining
            return id
        case "kept":
            guard let r = try? decoder.decode(KeptRecord.self, from: json),
                  let video = try? JSONDecoder().decode(FeedVideo.self, from: r.snapshot) else { return nil }
            let kept = context.kept(r.videoID) ?? { let n = KeptRecipe(video: video); context.insert(n); return n }()
            kept.snapshot = r.snapshot; kept.snapshotAt = r.snapshotAt; kept.savedAt = r.savedAt; kept.plannedFor = r.plannedFor
            kept.plannedMeal = r.plannedMeal
            kept.cookedDates = r.cookedDates
            return r.videoID
        case "setting":
            guard let r = try? decoder.decode(SettingRecord.self, from: json), settingKeys.contains(r.key),
                  let object = try? JSONSerialization.jsonObject(with: Data(r.json.utf8)) as? [String: Any],
                  let raw = object["v"], let value = SettingValue.fromJSON(raw) else { return nil }
            UserDefaults.standard.set(SettingValue.merge(key: r.key, remote: value), forKey: r.key)
            return r.key
        default:
            return nil
        }
    }

    private static func delete(kind: String, localID: String, _ context: ModelContext) throws {
        switch kind {
        case "shopping":
            for i in try context.fetch(FetchDescriptor<ShoppingItem>(predicate: #Predicate { $0.syncID == localID })) { context.delete(i) }
        case "inventory":
            for i in try context.fetch(FetchDescriptor<InventoryItem>(predicate: #Predicate { $0.syncID == localID })) { context.delete(i) }
        case "kept":
            if let k = context.kept(localID) { context.delete(k) }
        default:
            break
        }
    }

    /// Rows that existed before sync all got the same id when the field was added; give each its own.
    private static func fixDuplicateIDs(_ context: ModelContext) {
        var seen = Set<String>()
        for i in (try? context.fetch(FetchDescriptor<ShoppingItem>())) ?? [] {
            if !seen.insert(i.syncID).inserted { i.syncID = UUID().uuidString }
        }
        seen = []
        for i in (try? context.fetch(FetchDescriptor<InventoryItem>())) ?? [] {
            if !seen.insert(i.syncID).inserted { i.syncID = UUID().uuidString }
        }
        if context.hasChanges { try? context.save() }
    }

    /// Two devices that both had "onion" on the list before syncing: one row, with both amounts and recipes.
    private static func mergeDuplicateListItems(_ context: ModelContext) {
        let open = ((try? context.fetch(FetchDescriptor<ShoppingItem>(sortBy: [SortDescriptor(\.addedAt)]))) ?? []).filter { !$0.bought }
        for (_, rows) in Dictionary(grouping: open, by: { IngredientMatch.shared($0.key) }) where rows.count > 1 {
            let keep = rows[0]
            for extra in rows.dropFirst() {
                for amount in extra.amounts where !keep.amounts.contains(amount) { keep.amounts.append(amount) }
                for recipe in extra.recipes where !keep.recipes.contains(recipe) { keep.recipes.append(recipe) }
                keep.haveIt = keep.haveIt && extra.haveIt
                context.delete(extra)
            }
        }
    }
}

// MARK: Setting values

/// UserDefaults values ↔ JSON, and how two devices' values combine.
enum SettingValue {
    static func toJSON(_ value: Any) -> Any {
        switch value {
        case let data as Data: return ["$data": data.base64EncodedString()]
        case let array as [Any]: return array.map(toJSON)
        case let dict as [String: Any]: return dict.mapValues(toJSON)
        default: return value
        }
    }

    static func fromJSON(_ value: Any) -> Any? {
        if let dict = value as? [String: Any] {
            if dict.count == 1, let b64 = dict["$data"] as? String { return Data(base64Encoded: b64) }
            return dict.mapValues { fromJSON($0) ?? NSNull() }
        }
        if let array = value as? [Any] { return array.compactMap(fromJSON) }
        return value is NSNull ? nil : value
    }

    /// Logs are merged (nothing from either device is lost); everything else: the newer value as it came.
    static func merge(key: String, remote: Any) -> Any {
        let local = UserDefaults.standard.data(forKey: key)
        switch key {
        case "spendLog":
            guard let remoteData = remote as? Data else { return remote }
            return SyncedLog.merge(local: local, remote: remoteData, id: { (e: SpendLog.Entry) in e.id.uuidString }, date: \.date)
        case "pantryLog":
            guard let remoteData = remote as? Data else { return remote }
            let cleared = PantryLog.tossedClearedAt
            return SyncedLog.merge(local: local, remote: remoteData,
                                   id: { (e: PantryLog.Entry) in "\(e.date.timeIntervalSince1970)|\(e.key)|\(e.outcome.rawValue)" },
                                   date: \.date, keep: { PantryLog.keep($0, clearedAt: cleared) })
        case "spendRemoved":
            return SpendLog.mergeRemoved(remote as? [String: Any] ?? [:])
        case "tossedClearedAt":
            // The later Clear Tossed wins.
            let mine = UserDefaults.standard.double(forKey: key)
            return max(mine, (remote as? NSNumber)?.doubleValue ?? 0)
        case "pickHistory":
            // Tonight's Top 3 history from both devices: every video, with the earliest day it was a pick, so both
            // devices avoid the same dishes and get the same Top 3.
            guard let theirs = remote as? [String: Any] else { return remote }
            var merged = (UserDefaults.standard.dictionary(forKey: key) as? [String: String]) ?? [:]
            for (id, value) in theirs {
                guard let day = value as? String else { continue }
                if let mine = merged[id], mine <= day { continue }
                merged[id] = day
            }
            return merged
        default:
            return remote
        }
    }
}

// MARK: Keys

/// What's derived from the sync key. The key itself never leaves the device except when the owner sends it.
struct SyncKeys {
    let token: String
    private let sealKey: SymmetricKey
    private let idKey: SymmetricKey

    init?(_ text: String) {
        guard let raw = SyncKey.bytes(text) else { return nil }
        let master = SymmetricKey(data: raw)
        func derive(_ info: String) -> SymmetricKey {
            HKDF<SHA256>.deriveKey(inputKeyMaterial: master, salt: Data("foooood-sync-v1".utf8), info: Data(info.utf8), outputByteCount: 32)
        }
        token = derive("token").withUnsafeBytes { Data($0) }.map { String(format: "%02x", $0) }.joined()
        sealKey = derive("seal")
        idKey = derive("id")
    }

    /// Opaque record id: the server can't tell "onion" from "rice".
    func serverID(_ kind: String, _ localID: String) -> String {
        let mac = HMAC<SHA256>.authenticationCode(for: Data("\(kind)|\(localID)".utf8), using: idKey)
        return Data(mac).prefix(20).map { String(format: "%02x", $0) }.joined()
    }

    func seal(_ data: Data) -> String? {
        (try? AES.GCM.seal(data, using: sealKey))?.combined?.base64EncodedString()
    }

    func open(_ payload: String) -> Data? {
        guard let data = Data(base64Encoded: payload), let box = try? AES.GCM.SealedBox(combined: data) else { return nil }
        return try? AES.GCM.open(box, using: sealKey)
    }

    static func hash(_ data: Data) -> String {
        SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
    }
}

/// The sync key: 32 random bytes, shown as 43 letters and digits (base64url), kept in the Keychain on this device only.
enum SyncKey {
    private static let service = "foooood-sync"

    static func generate() -> String {
        var bytes = [UInt8](repeating: 0, count: 32)
        _ = SecRandomCopyBytes(kSecRandomDefault, bytes.count, &bytes)
        return Data(bytes).base64EncodedString()
            .replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "")
    }

    /// Accepts the key with or without spaces, line breaks, or as a foooood://sync?key=… link.
    static func parse(_ text: String) -> String? {
        var t = text.trimmingCharacters(in: .whitespacesAndNewlines)
        if let url = URL(string: t), let key = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems?.first(where: { $0.name == "key" })?.value {
            t = key
        }
        t = t.filter { !$0.isWhitespace }
        return bytes(t) == nil ? nil : t
    }

    static func bytes(_ text: String) -> Data? {
        var b64 = text.replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
        while b64.count % 4 != 0 { b64 += "=" }
        guard let data = Data(base64Encoded: b64), data.count == 32 else { return nil }
        return data
    }

    static func save(_ key: String) {
        delete()
        let item: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service,
                                   kSecAttrAccount as String: "key", kSecValueData as String: Data(key.utf8),
                                   kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly]
        SecItemAdd(item as CFDictionary, nil)
    }

    static func load() -> String? {
        let query: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service,
                                    kSecAttrAccount as String: "key", kSecReturnData as String: true]
        var out: AnyObject?
        guard SecItemCopyMatching(query as CFDictionary, &out) == errSecSuccess, let data = out as? Data else { return nil }
        return String(data: data, encoding: .utf8)
    }

    static func delete() {
        SecItemDelete([kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service,
                       kSecAttrAccount as String: "key"] as CFDictionary)
    }
}

/// What this device last synced: where it got to on the server, a hash per record, and changes not sent yet.
struct SyncState: Codable {
    struct Synced: Codable {
        let kind: String
        let localID: String
        let hash: String
    }

    var cursor = 0
    var synced: [String: Synced] = [:]
    var dirtyAt: [String: Int64] = [:]
    /// What each unsent change looked like when it was noticed. Optional: files from before 2026-12-24 don't have it.
    var dirtyHash: [String: String]? = nil

    /// A change not sent yet: dated now, unless it's the very change already noted.
    mutating func mark(_ id: String, hash: String, at now: Int64) {
        if dirtyAt[id] != nil, dirtyHash?[id] == nil || dirtyHash?[id] == hash { return }
        dirtyAt[id] = now
        dirtyHash = (dirtyHash ?? [:]).merging([id: hash]) { $1 }
    }

    /// Sent, or replaced by a newer one.
    mutating func settle(_ id: String) {
        dirtyAt[id] = nil
        dirtyHash?[id] = nil
    }

    private static var url: URL {
        let folder = URL.applicationSupportDirectory.appending(path: "Foooood", directoryHint: .isDirectory)
        try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        return folder.appending(path: "sync-state.json")
    }

    static func load() -> SyncState {
        (try? Data(contentsOf: url)).flatMap { try? JSONDecoder().decode(SyncState.self, from: $0) } ?? SyncState()
    }

    func save() throws {
        try JSONEncoder().encode(self).write(to: Self.url, options: .atomic)
    }

    static func reset() {
        try? FileManager.default.removeItem(at: url)
    }
}

// MARK: - Households (Phase 5, step 1, 2026-12-22)

/// This device's own key for the server (X-Foooood-Device): 32 random bytes as hex, in the Keychain on this device.
/// The server keeps only its SHA-256. Separate from the sync key, which the whole household shares.
enum DeviceKey {
    private static let service = "foooood-device"

    static func load() -> String? {
        let query: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service,
                                    kSecAttrAccount as String: "key", kSecReturnData as String: true]
        var out: AnyObject?
        guard SecItemCopyMatching(query as CFDictionary, &out) == errSecSuccess, let data = out as? Data else { return nil }
        return String(data: data, encoding: .utf8)
    }

    /// The key, made on first use.
    static func loadOrCreate() -> String {
        if let key = load() { return key }
        var bytes = [UInt8](repeating: 0, count: 32)
        _ = SecRandomCopyBytes(kSecRandomDefault, bytes.count, &bytes)
        let key = bytes.map { String(format: "%02x", $0) }.joined()
        let item: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service,
                                   kSecAttrAccount as String: "key", kSecValueData as String: Data(key.utf8),
                                   kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly]
        SecItemAdd(item as CFDictionary, nil)
        return key
    }

    static func delete() {
        SecItemDelete([kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service,
                       kSecAttrAccount as String: "key"] as CFDictionary)
    }

    /// A new key for joining. The Keychain keeps the old one when the app is deleted, and the server still knows
    /// it as a member, so a reinstalled app would be refused ("already in a household"); a device that isn't in a
    /// household always joins with a fresh key.
    static func fresh() -> String {
        delete()
        return loadOrCreate()
    }

    /// The key to send with requests: only once this device is in a household (a device still waiting for
    /// approval has a key the server doesn't know yet).
    static var forRequests: String? {
        UserDefaults.standard.data(forKey: "household") != nil ? load() : nil
    }
}

/// The household this device belongs to, and everything to join, add devices, invite and leave.
@MainActor
@Observable
final class HouseholdStore {
    static let shared = HouseholdStore()

    struct Household: Codable, Equatable {
        let id: String
        let name: String
        let zip: String?
        let isAdmin: Bool
    }

    private static let defaultsKey = "household"
    private(set) var household: Household? = {
        guard let data = UserDefaults.standard.data(forKey: defaultsKey) else { return nil }
        return try? JSONDecoder().decode(Household.self, from: data)
    }()
    var isMember: Bool { household != nil }

    /// A new household is still going through the welcome steps (channels, top channel, preferences).
    private static let onboardingKey = "household.onboarding"
    private(set) var onboarding: Bool = UserDefaults.standard.bool(forKey: "household.onboarding")
    /// The server said this household is paused (by the person who invited it).
    var paused = false
    /// The welcome screen shows instead of the app: not in a household, still setting up, or paused.
    var needsWelcome: Bool { isSettingUp || paused }
    var isSettingUp: Bool { household == nil || onboarding }

    func finishWelcome() {
        onboarding = false
        UserDefaults.standard.set(false, forKey: Self.onboardingKey)
    }

    /// The text sent with a device code, to someone joining this household on their own device.
    static func deviceInviteMessage(code: String, household: String, approver: String) -> String {
        let install = AppConfig.installURL.map { "1. Install Foooood: \($0.absoluteString)" }
            ?? "1. Install Foooood (I'll send you the link)."
        let spaced = code.count == 6 ? "\(code.prefix(3)) \(code.suffix(3))" : code
        return """
        Add your device to our household “\(household)” on Foooood. You'll share our shopping list, what's at home, saved recipes and dinner ideas.

        \(install)
        2. Open it and tap Add to My Household.
        3. Enter this code: \(spaced)

        Then tell me the 4-digit number your screen shows, so I can approve it on my \(approver). The code works once and expires in 24 hours.
        """
    }

    /// The text sent with a household invite code: the person creates their own household (owner, 2026-12-22).
    /// `from` is the inviting household's current name.
    static func inviteMessage(code: String, from: String?) -> String {
        let install = AppConfig.installURL.map { "1. Install Foooood: \($0.absoluteString)" }
            ?? "1. Install Foooood (I'll send you the link)."
        let who = from.map { "\($0) invited you to Foooood!" } ?? "You're invited to Foooood!"
        return """
        \(who) It picks vegetarian dinner ideas from YouTube cooking channels, with the recipe and what you already have at home. This code creates a new household for your home, with its own channels and lists.

        \(install)
        2. Open it and tap I Have an Invite Code.
        3. Enter this code: \(code)
        4. Give your household a name and enter your home address.

        The code works once and expires in 7 days.
        """
    }

    /// A new device's pending request: its one-time key pair waits here for the approval (memory only).
    @ObservationIgnored private var joinKey: Curve25519.KeyAgreement.PrivateKey?
    @ObservationIgnored private let api = APIClient()

    private func save(_ h: Household?) {
        household = h
        if let h, let data = try? JSONEncoder().encode(h) {
            UserDefaults.standard.set(data, forKey: Self.defaultsKey)
        } else {
            UserDefaults.standard.removeObject(forKey: Self.defaultsKey)
        }
    }

    /// The server's name for this household's sync space: SHA-256 of the sync token.
    private var syncSpace: String? {
        guard let text = SyncKey.load(), let keys = SyncKeys(text) else { return nil }
        return SyncKeys.hash(Data(keys.token.utf8))
    }

    static var defaultDeviceName: String {
        #if os(macOS)
        Host.current().localizedName ?? "Mac"
        #else
        UIDevice.current.model
        #endif
    }

    // MARK: Joining as a new household (an invite from the owner)

    /// Returns the address as the Census Bureau matched it. This device's lists stay; if sync is off, it starts
    /// with a new sync key for the household.
    func join(code: String, name: String, address: String, deviceName: String) async throws -> String {
        if SyncKey.load() == nil { _ = SyncEngine.shared.startNew() }
        let response = try await api.householdJoin(HouseholdJoinBody(
            code: code, householdName: name, address: address, deviceName: deviceName,
            deviceKey: DeviceKey.fresh(), syncSpace: syncSpace))
        // A new household picks its channels, top channel and preferences next (the welcome steps).
        onboarding = true
        UserDefaults.standard.set(true, forKey: Self.onboardingKey)
        save(Household(id: response.household.id, name: response.household.name, zip: response.household.zip,
                       isAdmin: response.household.isAdmin))
        return response.matchedAddress
    }

    // MARK: Adding this device to a household (a 6-digit code from a member's device)

    /// Sends the request; returns its id and the 4-digit number both screens show.
    func requestToJoin(code: String, deviceName: String) async throws -> (id: String, check: String) {
        let key = Curve25519.KeyAgreement.PrivateKey()
        joinKey = key
        let publicKey = key.publicKey.rawRepresentation.base64EncodedString()
        let response = try await api.householdDeviceRequest(DeviceRequestBody(
            code: code, deviceName: deviceName, deviceKey: DeviceKey.fresh(), publicKey: publicKey))
        return (response.requestId, Self.checkNumber(publicKey))
    }

    /// Asks whether the request was approved. Approved: opens the sealed sync key, joins sync, becomes a member.
    /// Returns the status ("pending", "approved", "denied", "expired").
    func checkRequest(_ id: String) async throws -> String {
        let status = try await api.householdRequestStatus(RequestStatusBody(requestId: id, deviceKey: DeviceKey.loadOrCreate()))
        guard status.status == "approved" else { return status.status }
        guard let joinKey, let sealed = status.sealedKey, let ephemeral = status.ephemeralKey,
              let h = status.household else { throw HouseholdIssue.handoff }
        let syncKey = try Self.open(sealed: sealed, ephemeral: ephemeral, with: joinKey)
        guard SyncEngine.shared.join(syncKey) else { throw HouseholdIssue.handoff }
        self.joinKey = nil
        save(Household(id: h.id, name: h.name, zip: h.zip, isAdmin: h.isAdmin))
        return "approved"
    }

    // MARK: A member's side

    func info() async throws -> HouseholdInfo {
        let info = try await api.householdInfo()
        // Keep the name / admin flag current; a removed device hears it here.
        let h = info.household
        save(Household(id: h.id, name: h.name, zip: h.zip, isAdmin: h.isAdmin))
        return info
    }

    func newDeviceCode() async throws -> CodeResponse { try await api.householdDeviceCode() }
    func newHouseholdInvite() async throws -> CodeResponse { try await api.householdInvite() }

    /// Approve a waiting device: seal the household's sync key for its public key, so only it can open it.
    func approve(_ request: HouseholdInfo.Pending) async throws {
        if SyncKey.load() == nil { _ = SyncEngine.shared.startNew() }
        guard let syncKey = SyncKey.load(), let peerData = Data(base64Encoded: request.publicKey),
              let peer = try? Curve25519.KeyAgreement.PublicKey(rawRepresentation: peerData) else { throw HouseholdIssue.handoff }
        let ephemeral = Curve25519.KeyAgreement.PrivateKey()
        let box = try AES.GCM.seal(Data(syncKey.utf8), using: try Self.boxKey(ephemeral, peer))
        guard let sealed = box.combined?.base64EncodedString() else { throw HouseholdIssue.handoff }
        try await api.householdApprove(ApproveBody(requestId: request.id, sealedKey: sealed,
                                                   ephemeralKey: ephemeral.publicKey.rawRepresentation.base64EncodedString()))
    }

    func deny(_ request: HouseholdInfo.Pending) async throws { try await api.householdPost("v1/household/deny", ["request_id": request.id]) }
    func remove(deviceID: String) async throws { try await api.householdPost("v1/household/devices/remove", ["device_id": deviceID]) }
    /// Any device renames itself; the main device renames them all.
    func rename(deviceID: String, to name: String) async throws {
        try await api.householdPost("v1/household/devices/rename", ["device_id": deviceID, "name": name])
    }
    func pause(householdID: String, paused: Bool) async throws {
        try await api.householdPost("v1/household/invited/pause", PauseBody(householdId: householdID, paused: paused))
    }
    func removeInvited(householdID: String) async throws {
        try await api.householdPost("v1/household/invited/remove", ["household_id": householdID])
    }

    /// This device leaves (its lists stay on it; sync stops). The last device leaving deletes the household.
    func leave() async throws {
        try await api.householdPost("v1/household/leave", [String: String]())
        forget()
    }

    /// Deletes the household, its devices and its synced data on the server, for everyone in it.
    func deleteHousehold() async throws {
        try await api.householdPost("v1/household/delete", [String: String]())
        forget()
    }

    /// The server says this device isn't in a household any more (removed, or the household was deleted).
    func forget() {
        finishWelcome()
        paused = false
        save(nil)
        DeviceKey.delete()
        SyncEngine.shared.turnOff()
    }

    // MARK: The sealed hand-over (X25519 → HKDF → AES-GCM)

    private static func boxKey(_ mine: Curve25519.KeyAgreement.PrivateKey, _ theirs: Curve25519.KeyAgreement.PublicKey) throws -> SymmetricKey {
        let secret = try mine.sharedSecretFromKeyAgreement(with: theirs)
        return secret.hkdfDerivedSymmetricKey(using: SHA256.self, salt: Data("foooood-household-v1".utf8),
                                              sharedInfo: Data("sync-key".utf8), outputByteCount: 32)
    }

    private static func open(sealed: String, ephemeral: String, with key: Curve25519.KeyAgreement.PrivateKey) throws -> String {
        guard let boxData = Data(base64Encoded: sealed), let ephData = Data(base64Encoded: ephemeral),
              let peer = try? Curve25519.KeyAgreement.PublicKey(rawRepresentation: ephData) else { throw HouseholdIssue.handoff }
        let box = try AES.GCM.SealedBox(combined: boxData)
        let data = try AES.GCM.open(box, using: try boxKey(key, peer))
        guard let text = String(data: data, encoding: .utf8) else { throw HouseholdIssue.handoff }
        return text
    }

    /// The 4-digit number both screens show for a request: from the new device's public key, so a swapped key
    /// (someone in the middle) shows a different number.
    nonisolated static func checkNumber(_ publicKeyBase64: String) -> String {
        let digest = SHA256.hash(data: Data(base64Encoded: publicKeyBase64) ?? Data())
        let n = digest.prefix(4).reduce(0) { ($0 << 8) | Int($1) }
        return String(format: "%04d", n % 10_000)
    }
}

enum HouseholdIssue: LocalizedError {
    case handoff
    var errorDescription: String? { "The household's key couldn't be passed to this device. Ask for a new code and try again." }
}

// MARK: Household API shapes

struct HouseholdJoinBody: Encodable {
    let code: String
    let householdName: String
    let address: String
    let deviceName: String
    let deviceKey: String
    let syncSpace: String?
}

struct HouseholdSummary: Decodable, Equatable {
    let id: String
    let name: String
    let zip: String?
    let isAdmin: Bool
}

struct HouseholdJoinResponse: Decodable {
    let household: HouseholdSummary
    let deviceId: String
    let matchedAddress: String
}

struct DeviceRequestBody: Encodable {
    let code: String
    let deviceName: String
    let deviceKey: String
    let publicKey: String
}

struct DeviceRequestResponse: Decodable { let requestId: String }
struct RequestStatusBody: Encodable { let requestId: String; let deviceKey: String }

struct RequestStatusResponse: Decodable {
    let status: String
    let sealedKey: String?
    let ephemeralKey: String?
    let household: HouseholdSummary?
}

struct ApproveBody: Encodable { let requestId: String; let sealedKey: String; let ephemeralKey: String }
struct PauseBody: Encodable { let householdId: String; let paused: Bool }
struct CodeResponse: Decodable { let code: String; let expiresAt: String }

struct HouseholdInfo: Decodable {
    struct Device: Decodable, Identifiable {
        let id: String
        let name: String
        let createdAt: String
        let lastSeenAt: String?
        let thisDevice: Bool
        /// The household's main device (its first): adds and removes devices.
        var isPrimary: Bool? = nil
    }
    struct Pending: Decodable, Identifiable {
        let id: String
        let deviceName: String
        let publicKey: String
        let createdAt: String
        var checkNumber: String { HouseholdStore.checkNumber(publicKey) }
    }
    struct Invited: Decodable, Identifiable {
        let id: String
        let name: String
        let zip: String?
        let status: String
        let createdAt: String
        let devices: Int
    }
    let household: HouseholdSummary
    let devices: [Device]
    let pending: [Pending]
    let invited: [Invited]
    /// What this device may do: the main device adds devices; the owner's main device also invites households.
    var canAddDevices: Bool? = nil
    var canInviteHouseholds: Bool? = nil
    /// The main device's name, for "Only … can add devices".
    var primaryDevice: String? = nil
}

/// GET /v1/household/usage: the owner view (households, 2026-12-22).
struct OwnerUsage: Decodable {
    struct Meter: Decodable, Identifiable {
        let key: String
        let label: String
        let used: Int
        let limit: Int
        let share: Double
        var id: String { key }
    }
    struct Cost: Decodable {
        struct Kind: Decodable, Identifiable {
            let kind: String
            let calls: Int
            let usd: Double
            var id: String { kind }
        }
        let todayUsd: Double
        let monthUsd: Double
        let byKind: [Kind]
        let note: String
    }
    struct Channels: Decodable {
        let followed: Int
        let pushOn: Int
        let lastNewVideoAt: String?
    }
    struct Household: Decodable, Identifiable {
        struct Use: Decodable, Identifiable {
            let kind: String
            let used: Int
            let cap: Int
            var id: String { kind }
        }
        let id: String
        let name: String
        let zip: String?
        let status: String
        let isAdmin: Bool
        let devices: Int
        let lastActive: String?
        let channels: Int
        let channelLimit: Int?
        let usage: [Use]
    }
    struct Day: Decodable, Identifiable {
        let day: String
        let youtubeUnits: Int
        let claudeCalls: Int
        let claudeUsd: Double
        var id: String { day }
    }
    let day: String
    let meters: [Meter]
    let warnings: [String]
    let claudeCost: Cost
    let channels: Channels
    let households: [Household]
    let history: [Day]
}

