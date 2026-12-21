//
//  KitchenSmarts.swift
//  Foooood
//
//  Phase 4 / Round 2: what's at home meets the recipes.
//  - KitchenStock: does a recipe's ingredient match something At Home (or a staple you always have)?
//  - StoreSection + SectionMemory: the part of the store an item is in, for shopping aisle by aisle.
//  - PantryLog: what was used up vs tossed, for the monthly waste line.
//  - DishIndex: recent dishes and their ingredients, so a use-by reminder can suggest one.
//

import Foundation
import SwiftUI

// MARK: What's at home vs a recipe

struct KitchenStock {
    struct Status {
        let have: Int
        let total: Int
        let missing: [String]
        /// At Home items this recipe would use up that go bad within 2 days.
        let usesSoon: [String]
        var missingCount: Int { total - have }
    }

    private let homeKeys: [String: InventoryItem]
    private let staples: Set<String>

    init(_ inventory: [InventoryItem]) {
        var keys: [String: InventoryItem] = [:]
        // The soonest-to-go-bad row wins when the same item is there twice.
        for item in inventory.sorted(by: { $0.useBy > $1.useBy }) where item.remaining > 0 { keys[item.key] = item }
        homeKeys = keys
        staples = PantryMemory.keys
    }

    var isEmpty: Bool { homeKeys.isEmpty }

    /// "baby potato" matches "potato", "fresh cilantro" matches "cilantro" (one ends with the other, on a word).
    private func homeItem(for ingredient: String) -> InventoryItem? {
        let key = ShoppingKey.make(ingredient)
        if let exact = homeKeys[key] { return exact }
        return homeKeys.first { home, _ in key.hasSuffix(" " + home) || home.hasSuffix(" " + key) }?.value
    }

    private func isStaple(_ ingredient: String) -> Bool {
        let key = ShoppingKey.make(ingredient)
        return staples.contains(key) || staples.contains { key.hasSuffix(" " + $0) }
    }

    /// At Home (or a staple you always have), for the house icon next to a recipe's ingredient.
    func isAtHome(_ ingredient: String) -> Bool {
        homeItem(for: ingredient) != nil || isStaple(ingredient)
    }

    /// nil when the recipe has no written ingredients. Optional ingredients don't count.
    func status(of recipe: Recipe?) -> Status? {
        guard let recipe, !recipe.watchOnly else { return nil }
        let needed = recipe.ingredients.filter { !$0.optional }
        guard !needed.isEmpty else { return nil }
        var have = 0
        var missing: [String] = []
        var soon: [String] = []
        for ingredient in needed {
            if let item = homeItem(for: ingredient.name) {
                have += 1
                if item.useSoon { soon.append(item.name) }
            } else if isStaple(ingredient.name) {
                have += 1
            } else {
                missing.append(ingredient.name)
            }
        }
        return Status(have: have, total: needed.count, missing: missing, usesSoon: Array(Set(soon)).sorted())
    }
}

// MARK: Store sections

enum StoreSection: String, CaseIterable, Identifiable {
    case produce, bakery, dairy, frozen, grains, lentils, spices, oils, pantry, snacks, drinks, household, other
    var id: Self { self }

    var title: String {
        switch self {
        case .produce: "Produce"
        case .bakery: "Bread & Bakery"
        case .dairy: "Dairy & Eggs"
        case .frozen: "Frozen"
        case .grains: "Rice, Atta & Grains"
        case .lentils: "Dals & Beans"
        case .spices: "Spices & Masalas"
        case .oils: "Oil & Ghee"
        case .pantry: "Pantry"
        case .snacks: "Snacks"
        case .drinks: "Drinks"
        case .household: "Household"
        case .other: "Other"
        }
    }

    var symbol: String {
        switch self {
        case .produce: "carrot"
        case .bakery: "birthday.cake"
        case .dairy: "cup.and.saucer"
        case .frozen: "snowflake"
        case .grains: "takeoutbag.and.cup.and.straw"
        case .lentils: "circle.grid.3x3"
        case .spices: "flame"
        case .oils: "drop"
        case .pantry: "cabinet"
        case .snacks: "popcorn"
        case .drinks: "waterbottle"
        case .household: "sparkles"
        case .other: "basket"
        }
    }
}

/// Item key → store section, as the server decided it (kept on the device so the list groups instantly).
enum SectionMemory {
    private static let defaultsKey = "storeSections"

    static var all: [String: String] {
        (UserDefaults.standard.dictionary(forKey: defaultsKey) as? [String: String]) ?? [:]
    }

    static func section(for key: String) -> StoreSection? {
        all[key].flatMap(StoreSection.init(rawValue:))
    }

    static func save(_ sections: [String: String]) {
        guard !sections.isEmpty else { return }
        var merged = all
        merged.merge(sections) { _, new in new }
        UserDefaults.standard.set(merged, forKey: defaultsKey)
    }
}

// MARK: Used up vs tossed

enum PantryLog {
    enum Outcome: String, Codable { case used, tossed }

    struct Entry: Codable {
        let date: Date
        let key: String
        let name: String
        let outcome: Outcome
    }

    private static let defaultsKey = "pantryLog"

    /// "Clear Tossed" sets this (seconds since 1970); tossed entries up to then are gone on every device.
    /// A time rather than a delete, because sync merges both devices' logs and would bring them back.
    static let tossedClearedKey = "tossedClearedAt"

    static var tossedClearedAt: Date? {
        let t = UserDefaults.standard.double(forKey: tossedClearedKey)
        return t > 0 ? Date(timeIntervalSince1970: t) : nil
    }

    static func keep(_ entry: Entry, clearedAt: Date?) -> Bool {
        !(entry.outcome == .tossed && entry.date <= (clearedAt ?? .distantPast))
    }

    static var entries: [Entry] {
        guard let data = UserDefaults.standard.data(forKey: defaultsKey) else { return [] }
        let cleared = tossedClearedAt
        return ((try? JSONDecoder().decode([Entry].self, from: data)) ?? []).filter { keep($0, clearedAt: cleared) }
    }

    /// Clear the tossed list (used-up counts stay).
    static func clearTossed() {
        UserDefaults.standard.set(Date.now.timeIntervalSince1970, forKey: tossedClearedKey)
        if let data = try? JSONEncoder().encode(entries) { UserDefaults.standard.set(data, forKey: defaultsKey) }
    }

    static func record(_ item: InventoryItem, _ outcome: Outcome) {
        var all = entries
        all.append(Entry(date: .now, key: item.key, name: item.name, outcome: outcome))
        // (entries already leaves out what Clear Tossed removed)
        if all.count > 600 { all.removeFirst(all.count - 600) }
        if let data = try? JSONEncoder().encode(all) { UserDefaults.standard.set(data, forKey: defaultsKey) }
    }

    struct Month {
        let used: Int
        let tossed: Int
        let tossedLastMonth: Int
        let tossedNames: [String]
    }

    static func thisMonth(_ entries: [Entry] = entries) -> Month {
        let calendar = Calendar.current
        let now = Date.now
        let lastMonth = calendar.date(byAdding: .month, value: -1, to: now) ?? now
        let this = entries.filter { calendar.isDate($0.date, equalTo: now, toGranularity: .month) }
        let last = entries.filter { calendar.isDate($0.date, equalTo: lastMonth, toGranularity: .month) }
        let tossed = this.filter { $0.outcome == .tossed }
        return Month(used: this.count - tossed.count, tossed: tossed.count,
                     tossedLastMonth: last.filter { $0.outcome == .tossed }.count,
                     tossedNames: Array(Set(tossed.map { $0.name.capitalized(with: .current) })).sorted())
    }
}

// MARK: Dishes for reminders

/// The dishes Tonight showed most recently, with their ingredient keys, so a reminder can say
/// "Spinach: today is the last good day. Try Palak Paneer."
enum DishIndex {
    struct Dish: Codable {
        let title: String
        let keys: [String]
    }

    private static let defaultsKey = "dishIndex"

    static func save(_ videos: [FeedVideo]) {
        let dishes = videos.compactMap { video -> Dish? in
            guard let recipe = video.recipe, !recipe.watchOnly, !recipe.ingredients.isEmpty else { return nil }
            return Dish(title: video.displayTitle, keys: recipe.ingredients.map { ShoppingKey.make($0.name) })
        }
        guard !dishes.isEmpty, let data = try? JSONEncoder().encode(Array(dishes.prefix(80))) else { return }
        UserDefaults.standard.set(data, forKey: defaultsKey)
    }

    /// A dish that uses one of these items (whole-word match at the end, like KitchenStock).
    static func dish(using keys: [String]) -> String? {
        guard let data = UserDefaults.standard.data(forKey: defaultsKey),
              let dishes = try? JSONDecoder().decode([Dish].self, from: data) else { return nil }
        let wanted = Set(keys)
        return dishes.first { dish in
            dish.keys.contains { k in wanted.contains(k) || wanted.contains { k.hasSuffix(" " + $0) } }
        }?.title
    }
}
