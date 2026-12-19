//
//  Theme.swift
//  Foooood
//
//  The look: saffron (the accent), herb green for fresh / cheapest, chili red for urgent, gold for favorites,
//  on a warm cream page. Rounded type for the app, a serif for dish names. Colors live in Assets.xcassets with
//  light and dark values.
//

import SwiftUI

enum Theme {
    static let saffron = Color.accentColor
    static let herb = Color("Herb")
    static let chili = Color("Chili")
    static let gold = Color("Gold")
    static let page = Color("Cream")
    static let card = Color("Card")
}

extension View {
    /// Warm page behind grouped lists (rows keep their own background).
    func themedList() -> some View {
        scrollContentBackground(.hidden)
            .background(Theme.page)
    }

    /// Dish names: a serif, like a menu.
    func dishTitle(_ style: Font = .title2) -> some View {
        font(style.weight(.bold)).fontDesign(.serif)
    }
}

/// A small pill: "45 min", "Punjabi", "Serves 4".
struct Chip: View {
    let text: String
    var systemImage: String?
    var color: Color = Theme.saffron

    var body: some View {
        HStack(spacing: 4) {
            if let systemImage { Image(systemName: systemImage).imageScale(.small) }
            Text(text)
        }
        .font(.caption.weight(.semibold))
        .foregroundStyle(color)
        .padding(.horizontal, 8)
        .padding(.vertical, 4)
        .background(color.opacity(0.14), in: .capsule)
    }
}

/// A store's name in its own color, so stores are easy to tell apart at a glance.
struct StoreBadge: View {
    let storeId: String
    let name: String
    var prominent = false

    static func color(_ storeId: String) -> Color {
        switch storeId {
        case "aldi": .indigo
        case "jewel": Theme.chili
        case "patel": Theme.saffron
        case "walmart": .blue
        case "costco": Theme.herb
        default: .gray
        }
    }

    var body: some View {
        Text(name)
            .font(prominent ? .subheadline.weight(.bold) : .caption2.weight(.bold))
            .foregroundStyle(prominent ? .white : Self.color(storeId))
            .padding(.horizontal, prominent ? 10 : 6)
            .padding(.vertical, prominent ? 4 : 2)
            .background(prominent ? AnyShapeStyle(Self.color(storeId)) : AnyShapeStyle(Self.color(storeId).opacity(0.14)), in: .capsule)
            .textCase(nil)
    }
}

/// A food-type icon for list items, from the item's name.
enum FoodIcon {
    private static let rules: [(words: [String], symbol: String, color: Color)] = [
        (["cilantro", "coriander", "mint", "curry leaf", "curry leaves", "methi", "basil", "dill", "spinach", "lettuce", "kale", "leaf", "greens"], "leaf.fill", Theme.herb),
        (["milk", "yogurt", "curd", "dahi", "paneer", "butter", "ghee", "cheese", "cream", "ricotta"], "drop.fill", .blue),
        (["egg"], "oval.portrait.fill", Theme.gold),
        (["chili", "chilli", "pepper", "masala", "cumin", "jeera", "turmeric", "haldi", "garam", "cardamom", "clove", "cinnamon", "mustard seed", "hing", "spice"], "flame.fill", Theme.chili),
        (["rice", "flour", "atta", "besan", "dal", "lentil", "toor", "moong", "chana", "rajma", "bean", "oats", "pasta", "poha", "sooji", "rava", "bread"], "takeoutbag.and.cup.and.straw.fill", Theme.gold),
        (["oil"], "drop.halffull", Theme.gold),
        (["onion", "potato", "tomato", "garlic", "ginger", "carrot", "cucumber", "cauliflower", "cabbage", "okra", "bhindi", "eggplant", "baingan", "peas", "squash", "gourd", "radish", "beet", "corn", "mushroom", "zucchini"], "carrot.fill", Theme.saffron),
        (["apple", "banana", "lemon", "lime", "mango", "orange", "grape", "berry", "avocado", "pomegranate", "coconut", "melon", "pineapple", "kiwi"], "basket.fill", Theme.herb),
    ]

    static func of(_ name: String) -> (symbol: String, color: Color) {
        let n = name.lowercased()
        for rule in rules where rule.words.contains(where: { n.contains($0) }) {
            return (rule.symbol, rule.color)
        }
        return ("cart.fill", .secondary)
    }
}

struct FoodIconView: View {
    let name: String

    var body: some View {
        let icon = FoodIcon.of(name)
        Image(systemName: icon.symbol)
            .font(.caption)
            .foregroundStyle(icon.color)
            .frame(width: 18)
            .accessibilityHidden(true)
    }
}
