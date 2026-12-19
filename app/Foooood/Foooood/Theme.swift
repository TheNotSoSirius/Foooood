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

/// Menu-style masthead: small caps on the left and right over a hairline ("FRIDAY, DEC 18 · DINNER EDITION").
struct Masthead: View {
    let leading: String
    var trailing: String?

    var body: some View {
        HStack(alignment: .firstTextBaseline) {
            Text(leading.uppercased())
            Spacer(minLength: 8)
            if let trailing { Text(trailing.uppercased()) }
        }
        .font(.caption.weight(.semibold))
        .tracking(1.4)
        .foregroundStyle(.secondary)
        .lineLimit(1)
        .minimumScaleFactor(0.8)
        .padding(.bottom, 6)
        .overlay(alignment: .bottom) { Rectangle().fill(.primary.opacity(0.8)).frame(height: 1) }
    }
}

extension View {
    /// The masthead as the first row of a List: no row background, page margins.
    func mastheadRow() -> some View {
        listRowBackground(Color.clear)
            .listRowInsets(EdgeInsets(top: 4, leading: 20, bottom: 0, trailing: 20))
            .listRowSeparator(.hidden)
    }
}

/// A List section header in the menu style: serif title, with an optional count in the accent color.
struct SectionHeading: View {
    let title: String
    var count: Int?
    var color: Color = Theme.saffron

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            Text(title)
                .dishTitle(.title3)
                .foregroundStyle(.primary)
            if let count {
                Text("\(count)")
                    .font(.subheadline.weight(.bold).monospacedDigit())
                    .foregroundStyle(color)
            }
        }
        .textCase(nil)
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(.isHeader)
    }
}

/// The "add an item" field with a saffron plus.
struct AddField: View {
    let prompt: String
    @Binding var text: String
    var focus: FocusState<Bool>.Binding
    let onSubmit: () -> Void

    var body: some View {
        HStack(spacing: 10) {
            Image(systemName: "plus.circle.fill")
                .font(.title3)
                .foregroundStyle(Theme.saffron)
                .accessibilityHidden(true)
            TextField(prompt, text: $text)
                .focused(focus)
                .submitLabel(.done)
                .autocorrectionDisabled()
                #if os(iOS)
                .textInputAutocapitalization(.never)
                #endif
                .onSubmit(onSubmit)
        }
    }
}

/// On the Mac, a list on the left and the recipe on the right (with the app's sidebar, three columns).
/// Elsewhere, a regular navigation stack.
struct AdaptiveNavigation<Content: View>: View {
    var placeholder = "Pick a Dish"
    @ViewBuilder var content: Content

    var body: some View {
        #if os(macOS)
        NavigationSplitView {
            content
                .navigationSplitViewColumnWidth(min: 320, ideal: 400, max: 560)
        } detail: {
            EmptyState(art: "EmptyBowl", title: placeholder, message: "Choose one on the left and its recipe opens here.")
                .background(Theme.page)
        }
        #else
        NavigationStack { content }
        #endif
    }
}

/// An empty screen with one of Foooood's own drawings (Assets: EmptyBasket, EmptyFridge, EmptyBowl, SleepyPot;
/// drawn by app/design/make_empty_art.py).
struct EmptyState<Actions: View>: View {
    let art: String
    let title: String
    let message: String
    @ViewBuilder var actions: Actions

    var body: some View {
        VStack(spacing: 12) {
            Image(art)
                .resizable()
                .scaledToFit()
                .frame(maxWidth: 200)
                .accessibilityHidden(true)
            Text(title)
                .dishTitle(.title2)
                .multilineTextAlignment(.center)
            Text(message)
                .foregroundStyle(.secondary)
                .multilineTextAlignment(.center)
                .frame(maxWidth: 320)
            actions
                .padding(.top, 4)
        }
        .padding(.horizontal, 32)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }
}

extension EmptyState where Actions == EmptyView {
    init(art: String, title: String, message: String) {
        self.init(art: art, title: title, message: message) { EmptyView() }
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
