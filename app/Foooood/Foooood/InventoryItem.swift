//
//  InventoryItem.swift
//  Foooood
//
//  Inventory (Phase 4, brought forward): what's at home and when to use it by. Items checked off on the shopping list
//  land here, dated the day they were checked; they can also be added by hand. Each item stays good for a number of
//  days (the server suggests it once per item; the owner's own number is remembered on this device and wins).
//

import Foundation
import SwiftData

@Model
final class InventoryItem {
    /// Same normalized key as the shopping list ("avocado").
    var key: String
    var name: String
    var boughtAt: Date
    /// Days it stays good counting from the day it was bought; nil until known (a week is assumed meanwhile).
    var useWithinDays: Int?
    /// counter, fridge, freezer or pantry
    var storage: String?
    /// One practical line: "Ripen on the counter, then refrigerate."
    var tip: String?
    var addedAt: Date
    /// How much is left: 1 = all, 0.5 = half ("Used Some" steps it down).
    var remaining: Double = 1.0
    /// Stable id for syncing between devices.
    var syncID: String = UUID().uuidString

    init(key: String, name: String, boughtAt: Date = .now, useWithinDays: Int? = nil) {
        self.key = key
        self.name = name
        self.boughtAt = boughtAt
        self.useWithinDays = useWithinDays
        self.addedAt = .now
    }

    static let assumedDays = 7

    /// The last day it's good.
    var useBy: Date {
        let calendar = Calendar.current
        return calendar.date(byAdding: .day, value: useWithinDays ?? Self.assumedDays, to: calendar.startOfDay(for: boughtAt)) ?? boughtAt
    }

    /// 0 = use today, negative = past its use-by day.
    var daysLeft: Int {
        let calendar = Calendar.current
        return calendar.dateComponents([.day], from: calendar.startOfDay(for: .now), to: useBy).day ?? 0
    }

    var useSoon: Bool { daysLeft <= 2 }
}

/// The owner's own "good for N days" per item, kept on this device; used for every later purchase of that item.
enum ShelfLifeMemory {
    private static let defaultsKey = "shelfLifeDays"

    static func days(for key: String) -> Int? {
        (UserDefaults.standard.dictionary(forKey: defaultsKey) as? [String: Int])?[key]
    }

    static func set(_ days: Int, for key: String) {
        var all = (UserDefaults.standard.dictionary(forKey: defaultsKey) as? [String: Int]) ?? [:]
        all[key] = days
        UserDefaults.standard.set(all, forKey: defaultsKey)
    }
}

extension ModelContext {
    /// Something just bought. Bags bought on different days are separate rows (they go bad on different days); the same
    /// item twice in one day is one row, full again.
    @discardableResult
    func addToInventory(name: String, key: String? = nil, boughtAt: Date = .now) -> InventoryItem? {
        let key = key ?? ShoppingKey.make(name)
        guard !key.isEmpty else { return nil }
        if let same = inventory(key: key, boughtOn: boughtAt).first {
            same.remaining = 1
            return same
        }
        let item = InventoryItem(key: key, name: name.trimmingCharacters(in: .whitespacesAndNewlines), boughtAt: boughtAt,
                                 useWithinDays: ShelfLifeMemory.days(for: key))
        insert(item)
        return item
    }

    /// Rows for this item (atta = wheat flour) bought on that day.
    func inventory(key: String, boughtOn date: Date) -> [InventoryItem] {
        let rows = (try? fetch(FetchDescriptor<InventoryItem>())) ?? []
        return rows.filter { IngredientMatch.shared($0.key) == IngredientMatch.shared(key) && Calendar.current.isDate($0.boughtAt, inSameDayAs: date) }
    }

    /// One row per item and day: until 2026-12-25 ticking an item off and scanning its receipt gave two, and two devices
    /// can still each add one. The row added first stays, the same one on every device; nothing else is lost, since rows
    /// from one day have the same use-by date.
    func mergeSameDayInventory() {
        let rows = ((try? fetch(FetchDescriptor<InventoryItem>())) ?? []).sorted { ($0.addedAt, $0.syncID) < ($1.addedAt, $1.syncID) }
        var kept: [InventoryItem] = []
        for extra in rows {
            guard let keep = kept.first(where: { Self.onePurchase($0, extra) }) else { kept.append(extra); continue }
            keep.remaining = max(keep.remaining, extra.remaining)
            keep.useWithinDays = keep.useWithinDays ?? extra.useWithinDays
            keep.storage = keep.storage ?? extra.storage
            keep.tip = keep.tip ?? extra.tip
            delete(extra)
        }
    }

    /// Rows added before this moment under two names ("atta" Dec 21, "wheat flour" Dec 22) are one purchase when they're
    /// up to 3 days apart; from then on both names go to the same row by themselves.
    private static let namesJoined = Date(timeIntervalSince1970: 1_798_264_800) // Dec 26, 2026, midnight in Chicago

    private static func onePurchase(_ a: InventoryItem, _ b: InventoryItem) -> Bool {
        guard IngredientMatch.shared(a.key) == IngredientMatch.shared(b.key) else { return false }
        if Calendar.current.isDate(a.boughtAt, inSameDayAs: b.boughtAt) { return true }
        return a.key != b.key && max(a.addedAt, b.addedAt) < namesJoined && abs(a.boughtAt.timeIntervalSince(b.boughtAt)) < 3 * 86_400
    }

    /// Whether this item is already at home.
    func hasInventory(key: String) -> Bool {
        ((try? fetch(FetchDescriptor<InventoryItem>())) ?? []).contains { IngredientMatch.shared($0.key) == IngredientMatch.shared(key) }
    }

    /// Whether this was already added from the same shopping trip (bought within 3 days, however it's named).
    func hasInventory(like key: String, boughtNear date: Date) -> Bool {
        let from = date.addingTimeInterval(-3 * 86_400), to = date.addingTimeInterval(3 * 86_400)
        let near = (try? fetch(FetchDescriptor<InventoryItem>(predicate: #Predicate { $0.boughtAt > from && $0.boughtAt < to }))) ?? []
        return near.contains { IngredientMatch.same($0.key, key) }
    }

    /// Undo for a shopping-list item unchecked by mistake: removes today's newest row for that item.
    func removeInventoryBoughtToday(key: String) {
        let start = Calendar.current.startOfDay(for: .now)
        var descriptor = FetchDescriptor<InventoryItem>(
            predicate: #Predicate { $0.key == key && $0.boughtAt >= start },
            sortBy: [SortDescriptor(\.addedAt, order: .reverse)]
        )
        descriptor.fetchLimit = 1
        if let item = try? fetch(descriptor).first { delete(item) }
    }
}
