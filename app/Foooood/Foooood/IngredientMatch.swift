//
//  IngredientMatch.swift
//  Foooood
//
//  Are two names the same thing in the kitchen? "baby potato" is potato, but "sweet potato" isn't, and neither is
//  "coconut milk" milk. The longer name may only add words that describe the item (size, color, freshness, a variety).
//  Works on ShoppingKey keys (lowercase, last word singular).
//

import Foundation

enum IngredientMatch {
    /// Words that never make it another ingredient.
    private static let describing = Set(
        ("fresh baby small medium large big extra jumbo tender ripe raw organic whole plain loose bagged frozen thawed peeled chopped diced " +
         "sliced minced grated shredded crushed boiled cooked mashed soaked roasted toasted unsalted salted fine coarse thick thin " +
         "full-fat low-fat reduced-fat fat-free skim warm hot cold lukewarm chilled iced boiling drinking tap filtered table sea kosher iodized " +
         "indian english persian greek italian hass roma russet yukon gold idaho gala fuji honeycrisp bartlett anjou cavendish " +
         "basmati jasmine sona masoori long-grain red white yellow purple golden brown").split(separator: " ").map(String.init)
    )
    /// Where a color, a temperature or a kind names something else: red pepper isn't pepper, brown sugar isn't sugar.
    private static let except: [String: Set<String>] = [
        "pepper": ["red", "yellow", "white", "purple", "brown", "golden", "hot", "italian", "roasted", "baby", "sliced"],
        "sugar": ["brown"], "raisin": ["golden"], "sauce": ["hot", "red", "white", "brown", "thick", "thin"], "chocolate": ["hot", "white"],
        "wine": ["red", "white"], "bean": ["red", "white", "baked"], "lentil": ["red", "yellow", "brown"], "corn": ["baby"], "butter": ["brown"],
        "cream": ["cold"], "milk": ["golden"], "yogurt": ["frozen"], "pea": ["yellow"], "date": ["indian"], "bay leaf": ["indian"], "mustard": ["yellow", "brown"], "onion": ["roasted"],
    ]
    /// Green is another ingredient for an onion, a bean or a pea, but not for these.
    private static let fineGreen: Set<String> = ["chili", "chilli", "chilly", "chily", "chile", "cabbage", "grape", "apple", "cardamom"]

    /// Two names for one thing (owner, 2026-12-25). Only the whole name or its end counts, after words that describe:
    /// "fresh curd" is yogurt, "bean curd" and "lemon curd" aren't.
    private static let otherNames = ["atta": "wheat flour", "curd": "yogurt"]

    /// The name both share ("curd" → "yogurt"); any other key comes back as it is.
    static func shared(_ key: String) -> String {
        for (other, name) in otherNames {
            if key == other { return name }
            guard key.hasSuffix(" " + other) else { continue }
            let before = key.dropLast(other.count + 1)
            if before.split(separator: " ").allSatisfy({ describing.contains(String($0)) }) { return before + " " + name }
        }
        return key
    }

    static func same(_ a: String, _ b: String) -> Bool {
        let a = shared(a), b = shared(b)
        if a == b { return true }
        let (short, long) = a.count < b.count ? (a, b) : (b, a)
        guard !short.isEmpty, long.hasSuffix(" " + short) else { return false }
        let base = short.split(separator: " ").last.map(String.init) ?? short
        let not = except[short] ?? except[base] ?? []
        return long.dropLast(short.count).split(separator: " ").map(String.init).allSatisfy { word in
            if word == "green" { return fineGreen.contains(base) }
            return describing.contains(word) && !not.contains(word)
        }
    }
}
