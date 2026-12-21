//
//  ShoppingItem.swift
//  Foooood
//
//  Phase 3 / S1: the shopping list, stored on this device with SwiftData.
//  One row per ingredient ("potato"), however many recipes need it: amounts with the same kind of unit are added up
//  (500 g + 1 kg = 1.5 kg), others are listed side by side (2 cups + 1 tbsp). "Have it" items stay on the list but
//  aren't bought; the app remembers them (PantryMemory) so they start as "Have it" next time.
//

import Foundation
import SwiftData

@Model
final class ShoppingItem {
    /// Normalized name used to merge rows and, later, to match store products: "potato", "green chili".
    var key: String
    /// Name as shown: the recipe's ingredient name, or what the owner typed.
    var name: String
    var amounts: [ShoppingAmount]
    var haveIt: Bool
    var bought: Bool
    /// Recipes the item came from ("Dum Aloo"), for the "for …" line.
    var recipes: [String]
    var addedAt: Date
    /// Stable id for syncing between devices.
    var syncID: String = UUID().uuidString

    init(key: String, name: String, amounts: [ShoppingAmount] = [], haveIt: Bool = false, recipes: [String] = []) {
        self.key = key
        self.name = name
        self.amounts = amounts
        self.haveIt = haveIt
        self.bought = false
        self.recipes = recipes
        self.addedAt = .now
    }

    /// "1.5 kg + 2 cups", or nil when no amount is known.
    var amountText: String? {
        let parts = amounts.compactMap(\.text)
        return parts.isEmpty ? nil : parts.joined(separator: " + ")
    }
}

/// An amount in a base unit (g, ml, tsp) or as written (cup, piece, inch…); quantity nil means "some".
struct ShoppingAmount: Codable, Hashable {
    var quantity: Double?
    var unit: String?

    /// Same-kind units are stored in one base unit so they can be added up.
    static func normalized(quantity: Double?, unit: String?) -> ShoppingAmount {
        let u = unit?.trimmingCharacters(in: .whitespaces).lowercased()
        guard let q = quantity else { return ShoppingAmount(quantity: nil, unit: u) }
        switch u {
        case "kg"?: return ShoppingAmount(quantity: q * 1000, unit: "g")
        case "l"?: return ShoppingAmount(quantity: q * 1000, unit: "ml")
        case "tbsp"?: return ShoppingAmount(quantity: q * 3, unit: "tsp")
        case "piece"?, "pieces"?, "pc"?, "pcs"?, ""?: return ShoppingAmount(quantity: q, unit: nil)
        default: return ShoppingAmount(quantity: q, unit: u)
        }
    }

    var text: String? {
        guard let q = quantity else { return nil }
        switch unit {
        case "g"?: return q >= 1000 ? "\(Self.number(q / 1000)) kg" : "\(Self.number(q)) g"
        case "ml"?: return q >= 1000 ? "\(Self.number(q / 1000)) l" : "\(Self.number(q)) ml"
        case "tsp"?: return q >= 3 && (q / 3).rounded() == q / 3 ? "\(Self.number(q / 3)) tbsp" : "\(Self.number(q)) tsp"
        case nil: return Self.number(q)
        case "cup"?: return "\(Self.number(q)) \(q == 1 ? "cup" : "cups")"
        case let u?: return "\(Self.number(q)) \(u)"
        }
    }

    static func number(_ q: Double) -> String {
        q.formatted(.number.precision(.fractionLength(0...2)))
    }
}

enum ShoppingKey {
    /// "  Red Onions " → "red onion"; "Tomatoes" → "tomato"; "Green Chillies" → "green chilly"…
    /// Good enough to merge what the owner types with the recipes' singular names.
    static func make(_ name: String) -> String {
        let words = name.lowercased()
            .replacingOccurrences(of: #"[^a-z0-9\s-]"#, with: " ", options: .regularExpression)
            .split(whereSeparator: \.isWhitespace)
            .map(String.init)
        guard var last = words.last else { return "" }
        if last.hasSuffix("oes") { last.removeLast(2) }                     // tomatoes, potatoes
        else if last.hasSuffix("ies"), last.count > 4 { last = String(last.dropLast(3)) + "y" } // berries
        else if last.hasSuffix("s"), !last.hasSuffix("ss"), last.count > 3 { last.removeLast() } // onions, chilis
        return (words.dropLast() + [last]).joined(separator: " ")
    }
}

/// Items the owner marked "Have it" before: they start as "Have it" when added again.
enum PantryMemory {
    private static let defaultsKey = "pantryKeys"
    private static let starters: Set<String> = ["salt", "water", "ice"]

    static var keys: Set<String> {
        Set(UserDefaults.standard.stringArray(forKey: defaultsKey) ?? Array(starters))
    }

    static func contains(_ key: String) -> Bool { keys.contains(key) }

    static func set(_ key: String, haveIt: Bool) {
        var k = keys
        if haveIt { k.insert(key) } else { k.remove(key) }
        UserDefaults.standard.set(Array(k).sorted(), forKey: defaultsKey)
    }
}

extension ModelContext {
    /// Add one ingredient (or typed item) to the list, merging with a row that has the same key.
    @discardableResult
    func addToShoppingList(name: String, quantity: Double? = nil, unit: String? = nil, recipe: String? = nil, haveIt: Bool? = nil) -> ShoppingItem? {
        let key = ShoppingKey.make(name)
        guard !key.isEmpty else { return nil }
        let amount = ShoppingAmount.normalized(quantity: quantity, unit: unit)
        var descriptor = FetchDescriptor<ShoppingItem>(predicate: #Predicate { $0.key == key && !$0.bought })
        descriptor.fetchLimit = 1
        let item: ShoppingItem
        if let existing = try? fetch(descriptor).first {
            item = existing
        } else {
            item = ShoppingItem(key: key, name: name.trimmingCharacters(in: .whitespacesAndNewlines),
                                haveIt: haveIt ?? PantryMemory.contains(key))
            insert(item)
        }
        if amount.quantity != nil {
            var amounts = item.amounts // copy, change, assign back: SwiftData sees one clean change
            if let i = amounts.firstIndex(where: { $0.unit == amount.unit && $0.quantity != nil }) {
                amounts[i].quantity = (amounts[i].quantity ?? 0) + (amount.quantity ?? 0)
            } else {
                amounts.append(amount)
            }
            item.amounts = amounts
        }
        if let recipe, !item.recipes.contains(recipe) { item.recipes.append(recipe) }
        return item
    }
}
