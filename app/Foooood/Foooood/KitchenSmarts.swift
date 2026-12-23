//
//  KitchenSmarts.swift
//  Foooood
//
//  Phase 4 / Round 2: what's at home meets the recipes.
//  - KitchenStock: does a recipe's ingredient match something At Home (or a staple you always have)?
//  - StoreSection + SectionMemory: the part of the store an item is in, for shopping aisle by aisle.
//  - StoreSections: those sections as shared state, for grouping List, At Home and Staples by category.
//  - PantryLog: what was used up vs tossed, for the monthly waste line.
//  - DishIndex: recent dishes and their ingredients, so a use-by reminder can suggest one.
//  - Autocomplete: suggestions for every text field (learned on this device, typo-tolerant).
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

extension StoreSection {
    /// A quick guess from the item's name, used while the server can't decide yet (its daily limit reached, or offline),
    /// so nothing sits under "Sorting…" for long. Not saved: the server's answer replaces it later.
    static func guess(_ name: String) -> StoreSection {
        let n = " " + name.lowercased() + " "
        // Whole words, plural too ("eggs" is dairy, "eggplant" isn't).
        func has(_ words: [String]) -> Bool {
            words.contains { n.contains(" \($0) ") || n.contains(" \($0)s ") || n.contains(" \($0)es ") }
        }
        if has(["egg", "milk", "paneer", "yogurt", "yoghurt", "curd", "dahi", "butter", "cheese", "cream", "buttermilk", "tofu"]) { return .dairy }
        if has(["ghee", "oil"]) { return .oils }
        if has(["frozen", "ice cream"]) { return .frozen }
        if has(["bread", "sourdough", "baguette", "croissant", "naan", "roti", "bun", "pav", "tortilla", "bagel"]) { return .bakery }
        if has(["rice", "atta", "flour", "maida", "besan", "sooji", "semolina", "rava", "poha", "oats", "quinoa", "pasta", "noodle", "vermicelli", "sevai", "macaroni", "spaghetti"]) { return .grains }
        if has(["dal", "lentil", "chana", "chickpea", "rajma", "bean", "moong", "urad", "masoor", "toor"]) { return .lentils }
        if has(["masala", "powder", "seed", "jeera", "cumin", "turmeric", "haldi", "chili flake", "cardamom", "clove", "cinnamon", "pepper", "hing", "asafoetida", "garam"]) { return .spices }
        if has(["juice", "soda", "water", "tea", "coffee"]) { return .drinks }
        if has(["chips", "namkeen", "biscuit", "cookie", "cracker"]) { return .snacks }
        if has(["soap", "detergent", "paper", "foil", "trash", "sponge", "dish"]) { return .household }
        if has(["sauce", "ketchup", "pickle", "achar", "jam", "sugar", "salt", "honey", "vinegar", "nut", "almond", "cashew", "raisin"]) { return .pantry }
        return .produce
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
        StoreSections.shared.reload()
    }
}

/// The known store sections, shared by the List, At Home and Staples screens so they all sort the same way.
@Observable
final class StoreSections {
    static let shared = StoreSections()

    /// Items of one store section; nil = not sorted yet.
    struct Group<Item>: Identifiable {
        let section: StoreSection?
        let items: [Item]
        var id: String { section?.rawValue ?? "unsorted" }
        var title: String { section?.title ?? "Sorting…" }
        var symbol: String { section?.symbol ?? "hourglass" }
    }

    private(set) var byKey: [String: StoreSection]
    /// Guesses from the name while the server hasn't placed an item (daily limit, offline). Never saved.
    private var guesses: [String: StoreSection] = [:]
    @ObservationIgnored private var askAgainAt = Date.distantPast
    @ObservationIgnored private var syncObserver: NSObjectProtocol?

    init() {
        byKey = SectionMemory.all.compactMapValues(StoreSection.init(rawValue:))
        // The other device sorted something: read them again.
        syncObserver = NotificationCenter.default.addObserver(forName: .fooooodSettingsSynced, object: nil, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated {
                guard let self else { return }
                self.reload()
            }
        }
    }

    func reload() {
        let saved = SectionMemory.all.compactMapValues(StoreSection.init(rawValue:))
        if saved != byKey { withAnimation { byKey = saved } }
    }

    /// Items grouped in the order you walk the store, keeping their order inside each group; unsorted ones last.
    func grouped<Item>(_ items: [Item], key: (Item) -> String) -> [Group<Item>] {
        let groups = Dictionary(grouping: items) { byKey[key($0)] ?? guesses[key($0)] }
        return (StoreSection.allCases.map { Optional($0) } + [nil]).compactMap { section in
            groups[section].map { Group(section: section, items: $0) }
        }
    }

    /// Place items by their name for now, so nothing sits under "Sorting…"; the server's answer replaces it.
    func guess(_ items: [MatchRequestItem]) {
        let missing = items.filter { byKey[$0.key] == nil && guesses[$0.key] == nil }
        guard !missing.isEmpty else { return }
        withAnimation { for item in missing { guesses[item.key] = StoreSection.guess(item.name) } }
    }

    /// Ask the server for the sections of items not sorted yet (it decides each item once, for good). Guessed ones are
    /// asked about again after an hour.
    func load(_ items: [MatchRequestItem]) async {
        var seen = Set<String>()
        let retry = Date.now >= askAgainAt
        var unknown = items.filter { byKey[$0.key] == nil && (retry || guesses[$0.key] == nil) && seen.insert($0.key).inserted }
        if retry, !unknown.isEmpty { askAgainAt = .now.addingTimeInterval(3600) }
        while !unknown.isEmpty, !Task.isCancelled {
            let batch = Array(unknown.prefix(60)) // the server's limit per request
            unknown.removeFirst(batch.count)
            let response = try? await APIClient().shelfLife(batch)
            SectionMemory.save(Dictionary((response?.items ?? []).compactMap { i in i.section.map { (i.key, $0) } }, uniquingKeysWith: { a, _ in a }))
            if Task.isCancelled { return } // the screen's next task asks again
            guess(batch)
        }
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
        Autocomplete.learnRecipes(videos) // dish and ingredient names for autocomplete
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

// MARK: - Autocomplete (2026-12-22)

/// Suggestions for every text field, worked out on this device from what the app already knows:
/// what you've added before (most used first), the Shopping catalog's items, the ingredients and dish names of
/// recipes Tonight has shown, and your recent searches. Typo-tolerant ("tomoto" → tomato) and it knows a few
/// other names for things ("brinjal" → eggplant, "bhindi" → okra).
enum Autocomplete {
    enum Source { case used, groceries, catalog, ingredients, dishes, searches }

    private enum Key {
        static let used = "autocomplete.used"          // [name: count]
        static let catalog = "autocomplete.catalog"    // [name]
        static let ingredients = "autocomplete.ingredients"
        static let dishes = "autocomplete.dishes"
        static let searches = "autocomplete.searches"  // newest first
    }

    /// Everyday items, so suggestions work before anything is learned.
    private static let basics = [
        "onion", "red onion", "tomato", "potato", "sweet potato", "garlic", "ginger", "green chili", "red chili",
        "cilantro", "mint", "curry leaves", "lemon", "lime", "cucumber", "carrot", "cabbage", "cauliflower",
        "broccoli", "spinach", "fenugreek leaves", "okra", "eggplant", "bell pepper", "green beans", "peas",
        "corn", "mushroom", "zucchini", "bottle gourd", "bitter gourd", "radish", "beetroot", "pumpkin",
        "green onion", "banana", "apple", "mango", "orange", "grapes", "pomegranate", "papaya", "pineapple",
        "watermelon", "strawberry", "avocado", "coconut", "milk", "yogurt", "paneer", "butter", "ghee", "cream",
        "cheese", "eggs", "tofu", "bread", "atta", "maida", "besan", "rava", "poha", "basmati rice", "rice",
        "toor dal", "moong dal", "masoor dal", "chana dal", "urad dal", "rajma", "chickpeas", "black chana",
        "oil", "mustard oil", "sugar", "jaggery", "salt", "turmeric", "red chili powder", "coriander powder",
        "cumin seeds", "mustard seeds", "garam masala", "hing", "cardamom", "cloves", "cinnamon", "bay leaf",
        "tamarind", "peanuts", "cashews", "almonds", "raisins", "tea", "coffee", "pasta", "noodles", "oats",
    ]

    /// Other names → the name used in the app (like the server's canonName, plus Hindi names).
    private static let otherNames: [String: String] = [
        "brinjal": "eggplant", "aubergine": "eggplant", "baingan": "eggplant", "capsicum": "bell pepper",
        "shimla mirch": "bell pepper", "bhindi": "okra", "ladyfinger": "okra", "lady finger": "okra",
        "chilli": "chili", "chile": "chili", "mirchi": "green chili", "yoghurt": "yogurt", "dahi": "yogurt",
        "garbanzo": "chickpeas", "chole": "chickpeas", "scallion": "green onion", "spring onion": "green onion",
        "courgette": "zucchini", "aloo": "potato", "pyaz": "onion", "pyaaz": "onion", "kanda": "onion",
        "tamatar": "tomato", "adrak": "ginger", "lehsun": "garlic", "lahsun": "garlic", "gobi": "cauliflower",
        "phool gobi": "cauliflower", "patta gobi": "cabbage", "palak": "spinach", "methi": "fenugreek leaves",
        "dhania": "cilantro", "coriander leaves": "cilantro", "pudina": "mint", "kakdi": "cucumber",
        "kheera": "cucumber", "gajar": "carrot", "matar": "peas", "mooli": "radish", "lauki": "bottle gourd",
        "karela": "bitter gourd", "nimbu": "lemon", "haldi": "turmeric", "jeera": "cumin seeds",
        "rai": "mustard seeds", "elaichi": "cardamom", "laung": "cloves", "dalchini": "cinnamon",
        "imli": "tamarind", "gud": "jaggery", "chawal": "rice", "doodh": "milk", "makhan": "butter",
    ]

    // MARK: Learning

    /// Something was added from a text field (list, At Home, staple, dislike): it ranks higher next time.
    static func recordUse(_ name: String) {
        let n = clean(name)
        guard n.count >= 2 else { return }
        var used = UserDefaults.standard.dictionary(forKey: Key.used) as? [String: Int] ?? [:]
        used[n, default: 0] += 1
        if used.count > 600 { // keep the most used
            used = Dictionary(uniqueKeysWithValues: used.sorted { $0.value > $1.value }.prefix(500).map { ($0.key, $0.value) })
        }
        UserDefaults.standard.set(used, forKey: Key.used)
    }

    /// The Shopping tab loaded its catalog: every item name becomes a suggestion.
    static func learnCatalog(_ names: [String]) { store(names, key: Key.catalog, limit: 2000) }

    /// Tonight loaded: its dish names and ingredient names.
    static func learnRecipes(_ videos: [FeedVideo]) {
        let withRecipes = videos.compactMap(\.recipe)
        merge(withRecipes.map(\.title), key: Key.dishes, limit: 400)
        merge(withRecipes.flatMap { $0.ingredients.map(\.name) }, key: Key.ingredients, limit: 1500)
    }

    static func recordSearch(_ query: String) {
        let q = query.trimmingCharacters(in: .whitespacesAndNewlines)
        guard q.count >= 2 else { return }
        var recent = UserDefaults.standard.stringArray(forKey: Key.searches) ?? []
        recent.removeAll { $0.caseInsensitiveCompare(q) == .orderedSame }
        recent.insert(q, at: 0)
        UserDefaults.standard.set(Array(recent.prefix(30)), forKey: Key.searches)
    }

    static var recentSearches: [String] { UserDefaults.standard.stringArray(forKey: Key.searches) ?? [] }

    // MARK: Suggesting

    /// Grocery names for the add fields: used before, the catalog, recipe ingredients and everyday items.
    /// `boost` (like what's on the shopping list) ranks first; `exclude` (already there) is left out.
    static func groceries(_ text: String, boost: [String] = [], exclude: Set<String> = [], limit: Int = 6) -> [String] {
        suggest(text, sources: [.used, .groceries, .catalog, .ingredients], boost: boost, exclude: exclude, limit: limit)
    }

    /// Ingredient names (Preferences › dislikes).
    static func ingredients(_ text: String, exclude: Set<String> = [], limit: Int = 6) -> [String] {
        suggest(text, sources: [.used, .ingredients, .groceries, .catalog], exclude: exclude, limit: limit)
    }

    /// Recipe Search: recent searches, dish names and ingredients.
    static func searches(_ text: String, limit: Int = 6) -> [String] {
        suggest(text, sources: [.searches, .dishes, .ingredients, .groceries], keepCase: true, limit: limit)
    }

    /// The Shopping tab's own item names.
    static func catalog(_ text: String, limit: Int = 6) -> [String] {
        suggest(text, sources: [.catalog, .groceries], limit: limit)
    }

    private static func suggest(_ text: String, sources: [Source], boost: [String] = [], exclude: Set<String> = [],
                                keepCase: Bool = false, limit: Int) -> [String] {
        let typed = clean(text)
        guard typed.count >= 1 else { return [] }
        let defaults = UserDefaults.standard
        let used = defaults.dictionary(forKey: Key.used) as? [String: Int] ?? [:]
        var candidates: [(String, Double)] = boost.map { ($0, 50.0) }
        for source in sources {
            switch source {
            case .used: candidates += used.map { ($0.key, 20 + Double(min($0.value, 20))) }
            case .searches: candidates += recentSearches.enumerated().map { ($0.element, 30 - Double($0.offset) / 2) }
            case .groceries: candidates += basics.map { ($0, 2.0) }
            case .catalog: candidates += (defaults.stringArray(forKey: Key.catalog) ?? []).map { ($0, 3.0) }
            case .ingredients: candidates += (defaults.stringArray(forKey: Key.ingredients) ?? []).map { ($0, 1.0) }
            case .dishes: candidates += (defaults.stringArray(forKey: Key.dishes) ?? []).map { ($0, 4.0) }
            }
        }
        // Another name typed ("brinjal") puts the app's name ("eggplant") at the top.
        let aliasHits = otherNames.filter { $0.key.hasPrefix(typed) || (typed.count >= 4 && $0.key == typed) }.map(\.value)
        candidates += aliasHits.map { ($0, 40.0) }

        let excluded = Set(exclude.map { ShoppingKey.make($0) })
        var best: [String: (display: String, score: Double)] = [:]
        for (name, base) in candidates {
            let n = clean(name)
            guard n.count >= 2 else { continue }
            let isAlias = aliasHits.contains(name)
            guard let match = isAlias ? 3 : matchScore(typed, n) else { continue }
            let key = keepCase ? n : ShoppingKey.make(n)
            guard !key.isEmpty, !excluded.contains(key) else { continue }
            let score = match * 100 + base - Double(n.count) / 10 // shorter, plainer names first on a tie
            if score > (best[key]?.score ?? -1) {
                best[key] = (keepCase ? name.trimmingCharacters(in: .whitespaces) : display(n), score)
            }
        }
        return best.values.sorted { $0.score > $1.score }.prefix(limit).map(\.display)
    }

    /// Does this name match what was typed (same rules as the suggestions: start, any word, contains, a typo)?
    static func matches(_ text: String, _ name: String) -> Bool {
        let typed = clean(text)
        return !typed.isEmpty && matchScore(typed, clean(name)) != nil
    }

    /// 3 = starts with what was typed, 2 = a word starts with it, 1 = contains it, 0.5 = close (a typo or two).
    private static func matchScore(_ typed: String, _ name: String) -> Double? {
        if name.hasPrefix(typed) { return 3 }
        let words = name.split(separator: " ").map(String.init)
        if words.contains(where: { $0.hasPrefix(typed) }) { return 2 }
        if typed.count >= 3, name.contains(typed) { return 1 }
        if typed.count >= 4 {
            let allowed = typed.count >= 7 ? 2 : 1
            for word in [name] + words where abs(word.count - typed.count) <= allowed + 2 {
                // Compare with the same number of letters, so a half-typed word with a typo still matches.
                let head = String(word.prefix(typed.count))
                if editDistance(typed, head) <= allowed { return 0.5 }
            }
        }
        return nil
    }

    /// Letters only, lowercase, single spaces.
    private static func clean(_ s: String) -> String {
        s.folding(options: [.caseInsensitive, .diacriticInsensitive], locale: nil)
            .lowercased()
            .replacingOccurrences(of: #"[^a-z0-9\s]"#, with: " ", options: .regularExpression)
            .split(whereSeparator: \.isWhitespace)
            .joined(separator: " ")
    }

    private static func display(_ n: String) -> String { n.prefix(1).uppercased() + n.dropFirst() }

    /// Damerau–Levenshtein (adjacent swaps count as one).
    private static func editDistance(_ a: String, _ b: String) -> Int {
        let a = Array(a), b = Array(b)
        if a.isEmpty { return b.count }
        if b.isEmpty { return a.count }
        var d = Array(repeating: Array(repeating: 0, count: b.count + 1), count: a.count + 1)
        for i in 0...a.count { d[i][0] = i }
        for j in 0...b.count { d[0][j] = j }
        for i in 1...a.count {
            for j in 1...b.count {
                let cost = a[i - 1] == b[j - 1] ? 0 : 1
                d[i][j] = min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost)
                if i > 1, j > 1, a[i - 1] == b[j - 2], a[i - 2] == b[j - 1] { d[i][j] = min(d[i][j], d[i - 2][j - 2] + 1) }
            }
        }
        return d[a.count][b.count]
    }

    private static func store(_ names: [String], key: String, limit: Int) {
        var seen = Set<String>()
        let unique = names.map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty && seen.insert($0.lowercased()).inserted }
        UserDefaults.standard.set(Array(unique.prefix(limit)), forKey: key)
    }

    private static func merge(_ names: [String], key: String, limit: Int) {
        store(names + (UserDefaults.standard.stringArray(forKey: key) ?? []), key: key, limit: limit)
    }
}
