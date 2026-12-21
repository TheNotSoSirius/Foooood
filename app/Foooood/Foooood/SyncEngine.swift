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
        var state = SyncState.load()
        let now = Int64(Date.now.timeIntervalSince1970 * 1000)

        // 1. What changed here since the last sync (each change keeps the time it was first noticed).
        // A device joining for the first time: its settings count as the oldest, so the ones already synced
        // (favorites, preferences) win over its defaults. Its list, At Home and recipes are simply combined.
        let joining = state.cursor == 0 && state.synced.isEmpty
        var local = Self.snapshot(context, keys)
        for (sid, record) in local where state.synced[sid]?.hash != record.hash && state.dirtyAt[sid] == nil {
            state.dirtyAt[sid] = joining && record.kind == "setting" ? 1_600_000_000_000 : now
        }
        for sid in state.synced.keys where local[sid] == nil && state.dirtyAt[sid] == nil {
            state.dirtyAt[sid] = now
        }

        // 2. Fetch what the other device sent. A local change that's newer wins over it.
        var appliedSettings = false
        var more = true
        while more {
            let page = try await api.syncPull(token: keys.token, since: state.cursor)
            for remote in page.records {
                if let dirty = state.dirtyAt[remote.id], dirty > remote.updatedAt { continue }
                if remote.deleted {
                    if let known = state.synced[remote.id] { Self.delete(kind: known.kind, localID: known.localID, context) }
                    state.synced[remote.id] = nil
                    state.dirtyAt[remote.id] = nil
                    continue
                }
                guard let payload = remote.payload, let json = keys.open(payload),
                      let localID = Self.apply(kind: remote.kind, json: json, context) else { continue }
                if remote.kind == "setting" { appliedSettings = true }
                state.synced[remote.id] = .init(kind: remote.kind, localID: localID, hash: SyncKeys.hash(json))
                state.dirtyAt[remote.id] = nil
            }
            state.cursor = page.seq
            more = page.more
        }
        Self.mergeDuplicateListItems(context)
        if context.hasChanges { try? context.save() }
        if appliedSettings { NotificationCenter.default.post(name: .fooooodSettingsSynced, object: nil) }

        // 3. Send this device's changes (a merge may have changed something again, so look once more).
        local = Self.snapshot(context, keys)
        for (sid, record) in local where state.synced[sid]?.hash != record.hash && state.dirtyAt[sid] == nil {
            state.dirtyAt[sid] = now
        }
        for sid in state.synced.keys where local[sid] == nil && state.dirtyAt[sid] == nil {
            state.dirtyAt[sid] = now
        }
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
                state.dirtyAt[sid] = nil
            }
            state.save()
        }
        state.save()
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
    }

    private struct SettingRecord: Codable {
        let key: String
        /// The UserDefaults value as JSON (Data values as {"$data": base64}).
        let json: String
    }

    /// Settings that follow the owner between devices (not per-device things like which list view is open).
    static let settingKeys = ["favoriteChannelIDs", "prefs.maxMinutes", "prefs.dislikes", "prefs.regions", "pantryKeys",
                              "shelfLifeDays", "storeSections", "spendLog", "pantryLog", "extraStopThreshold", "pickHistory", "staples", "tossedClearedAt"]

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

    private static func record(_ kind: String, _ localID: String, _ value: some Encodable, _ keys: SyncKeys) -> (String, LocalRecord)? {
        guard let json = try? encoder.encode(value) else { return nil }
        return (keys.serverID(kind, localID), LocalRecord(kind: kind, localID: localID, json: json, hash: SyncKeys.hash(json)))
    }

    static func snapshot(_ context: ModelContext, _ keys: SyncKeys) -> [String: LocalRecord] {
        var out: [String: LocalRecord] = [:]
        for i in (try? context.fetch(FetchDescriptor<ShoppingItem>())) ?? [] {
            if case let (sid, r)? = record("shopping", i.syncID, ShoppingRecord(syncID: i.syncID, key: i.key, name: i.name, amounts: i.amounts,
                haveIt: i.haveIt, bought: i.bought, recipes: i.recipes, addedAt: i.addedAt), keys) { out[sid] = r }
        }
        for i in (try? context.fetch(FetchDescriptor<InventoryItem>())) ?? [] {
            if case let (sid, r)? = record("inventory", i.syncID, InventoryRecord(syncID: i.syncID, key: i.key, name: i.name, boughtAt: i.boughtAt,
                useWithinDays: i.useWithinDays, storage: i.storage, tip: i.tip, addedAt: i.addedAt, remaining: i.remaining), keys) { out[sid] = r }
        }
        for k in (try? context.fetch(FetchDescriptor<KeptRecipe>())) ?? [] {
            if case let (sid, r)? = record("kept", k.videoID, KeptRecord(videoID: k.videoID, snapshot: k.snapshot, snapshotAt: k.snapshotAt,
                savedAt: k.savedAt, cookedDates: k.cookedDates.sorted(), plannedFor: k.plannedFor), keys) { out[sid] = r }
        }
        for key in settingKeys {
            guard let value = UserDefaults.standard.object(forKey: key),
                  let data = try? JSONSerialization.data(withJSONObject: ["v": SettingValue.toJSON(value)], options: [.sortedKeys]),
                  let json = String(data: data, encoding: .utf8) else { continue }
            if case let (sid, r)? = record("setting", key, SettingRecord(key: key, json: json), keys) { out[sid] = r }
        }
        return out
    }

    /// Writes a record from the other device here. Returns its local id.
    private static func apply(kind: String, json: Data, _ context: ModelContext) -> String? {
        switch kind {
        case "shopping":
            guard let r = try? decoder.decode(ShoppingRecord.self, from: json) else { return nil }
            let id = r.syncID
            let item = (try? context.fetch(FetchDescriptor<ShoppingItem>(predicate: #Predicate { $0.syncID == id })))?.first
                ?? { let n = ShoppingItem(key: r.key, name: r.name); n.syncID = id; context.insert(n); return n }()
            item.key = r.key; item.name = r.name; item.amounts = r.amounts; item.haveIt = r.haveIt
            item.bought = r.bought; item.recipes = r.recipes; item.addedAt = r.addedAt
            return id
        case "inventory":
            guard let r = try? decoder.decode(InventoryRecord.self, from: json) else { return nil }
            let id = r.syncID
            let item = (try? context.fetch(FetchDescriptor<InventoryItem>(predicate: #Predicate { $0.syncID == id })))?.first
                ?? { let n = InventoryItem(key: r.key, name: r.name); n.syncID = id; context.insert(n); return n }()
            item.key = r.key; item.name = r.name; item.boughtAt = r.boughtAt; item.useWithinDays = r.useWithinDays
            item.storage = r.storage; item.tip = r.tip; item.addedAt = r.addedAt; item.remaining = r.remaining
            return id
        case "kept":
            guard let r = try? decoder.decode(KeptRecord.self, from: json),
                  let video = try? JSONDecoder().decode(FeedVideo.self, from: r.snapshot) else { return nil }
            let kept = context.kept(r.videoID) ?? { let n = KeptRecipe(video: video); context.insert(n); return n }()
            kept.snapshot = r.snapshot; kept.snapshotAt = r.snapshotAt; kept.savedAt = r.savedAt; kept.plannedFor = r.plannedFor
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

    private static func delete(kind: String, localID: String, _ context: ModelContext) {
        switch kind {
        case "shopping":
            for i in (try? context.fetch(FetchDescriptor<ShoppingItem>(predicate: #Predicate { $0.syncID == localID }))) ?? [] { context.delete(i) }
        case "inventory":
            for i in (try? context.fetch(FetchDescriptor<InventoryItem>(predicate: #Predicate { $0.syncID == localID }))) ?? [] { context.delete(i) }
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
        for (_, rows) in Dictionary(grouping: open, by: \.key) where rows.count > 1 {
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
            let a = (local.flatMap { try? JSONDecoder().decode([SpendLog.Entry].self, from: $0) }) ?? []
            let b = (try? JSONDecoder().decode([SpendLog.Entry].self, from: remoteData)) ?? []
            var byID: [UUID: SpendLog.Entry] = [:]
            for e in a + b { byID[e.id] = e }
            return (try? JSONEncoder().encode(byID.values.sorted { $0.date < $1.date })) ?? remoteData
        case "pantryLog":
            guard let remoteData = remote as? Data else { return remote }
            let a = (local.flatMap { try? JSONDecoder().decode([PantryLog.Entry].self, from: $0) }) ?? []
            let b = (try? JSONDecoder().decode([PantryLog.Entry].self, from: remoteData)) ?? []
            var seen = Set<String>()
            let cleared = PantryLog.tossedClearedAt
            let merged = (a + b).filter { seen.insert("\($0.date.timeIntervalSince1970)|\($0.key)|\($0.outcome.rawValue)").inserted }
                .filter { PantryLog.keep($0, clearedAt: cleared) }
                .sorted { $0.date < $1.date }
            return (try? JSONEncoder().encode(merged)) ?? remoteData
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

    private static var url: URL {
        let folder = URL.applicationSupportDirectory.appending(path: "Foooood", directoryHint: .isDirectory)
        try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        return folder.appending(path: "sync-state.json")
    }

    static func load() -> SyncState {
        (try? Data(contentsOf: url)).flatMap { try? JSONDecoder().decode(SyncState.self, from: $0) } ?? SyncState()
    }

    func save() {
        if let data = try? JSONEncoder().encode(self) { try? data.write(to: Self.url, options: .atomic) }
    }

    static func reset() {
        try? FileManager.default.removeItem(at: url)
    }
}
