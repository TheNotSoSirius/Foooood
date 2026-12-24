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
    /// Something just bought. Each purchase is its own row (two bags bought a week apart go bad on different days).
    @discardableResult
    func addToInventory(name: String, key: String? = nil, boughtAt: Date = .now) -> InventoryItem? {
        let key = key ?? ShoppingKey.make(name)
        guard !key.isEmpty else { return nil }
        let item = InventoryItem(key: key, name: name.trimmingCharacters(in: .whitespacesAndNewlines), boughtAt: boughtAt,
                                 useWithinDays: ShelfLifeMemory.days(for: key))
        insert(item)
        return item
    }

    /// Whether anything with this key is already at home.
    func hasInventory(key: String) -> Bool {
        var descriptor = FetchDescriptor<InventoryItem>(predicate: #Predicate { $0.key == key })
        descriptor.fetchLimit = 1
        return ((try? fetchCount(descriptor)) ?? 0) > 0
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
