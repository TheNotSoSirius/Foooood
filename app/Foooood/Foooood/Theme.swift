//
//  Theme.swift
//  Foooood
//
//  The look: saffron (the accent), herb green for fresh / cheapest, chili red for urgent, gold for favorites,
//  on a warm cream page. Rounded type for the app, a serif for dish names. Colors live in Assets.xcassets with
//  light and dark values.
//

import SwiftUI
#if os(iOS)
import UIKit
#endif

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
    /// SF Symbol before the title (store sections).
    var symbol: String?

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            if let symbol {
                Image(systemName: symbol)
                    .foregroundStyle(color)
                    .accessibilityHidden(true)
            }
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

/// Which sections are closed, kept on this device (@AppStorage "collapsedSections"). Ids look like "list.produce".
struct CollapsedSections: RawRepresentable, Equatable {
    static let storageKey = "collapsedSections"
    private var ids: Set<String> = []

    init() {}
    init(rawValue: String) { ids = Set(rawValue.split(separator: "\n").map(String.init)) }
    var rawValue: String { ids.sorted().joined(separator: "\n") }

    func contains(_ id: String) -> Bool { ids.contains(id) }
    mutating func toggle(_ id: String) {
        if ids.remove(id) == nil { ids.insert(id) }
    }
}

/// A List section that opens and closes when its heading is tapped; it stays that way next time.
/// (Section(isExpanded:) only shows its arrow in sidebar-style lists, so the heading does it here.)
struct CollapsibleSection<Rows: View, Footer: View>: View {
    let id: String
    let title: String
    var count: Int?
    var color: Color = Theme.saffron
    var symbol: String?
    @ViewBuilder let rows: () -> Rows
    @ViewBuilder let footer: () -> Footer
    @AppStorage(CollapsedSections.storageKey) private var collapsed = CollapsedSections()

    init(id: String, title: String, count: Int? = nil, color: Color = Theme.saffron, symbol: String? = nil,
         @ViewBuilder rows: @escaping () -> Rows, @ViewBuilder footer: @escaping () -> Footer) {
        self.id = id
        self.title = title
        self.count = count
        self.color = color
        self.symbol = symbol
        self.rows = rows
        self.footer = footer
    }

    var body: some View {
        let isOpen = !collapsed.contains(id)
        Section {
            if isOpen { rows() }
        } header: {
            Button {
                withAnimation { collapsed.toggle(id) }
            } label: {
                HStack(spacing: 8) {
                    SectionHeading(title: title, count: count, color: color, symbol: symbol)
                    Spacer(minLength: 8)
                    Image(systemName: "chevron.down")
                        .font(.footnote.weight(.semibold))
                        .foregroundStyle(.secondary)
                        .rotationEffect(.degrees(isOpen ? 0 : -90))
                        .accessibilityHidden(true)
                }
                .frame(minHeight: 32)
                .contentShape(.rect)
            }
            .buttonStyle(.plain)
            .textCase(nil)
            .accessibilityAddTraits(.isHeader)
            .accessibilityValue(isOpen ? "Expanded" : "Collapsed")
        } footer: {
            if isOpen { footer() }
        }
    }
}

extension CollapsibleSection where Footer == EmptyView {
    init(id: String, title: String, count: Int? = nil, color: Color = Theme.saffron, symbol: String? = nil,
         @ViewBuilder rows: @escaping () -> Rows) {
        self.init(id: id, title: title, count: count, color: color, symbol: symbol, rows: rows, footer: { EmptyView() })
    }
}

/// The "add an item" field with a saffron plus.
struct AddField: View {
    let prompt: String
    @Binding var text: String
    var focus: FocusState<Bool>.Binding
    /// Autocomplete for what's typed (Autocomplete.groceries…); nil shows none.
    var suggest: ((String) -> [String])? = nil
    let onSubmit: () -> Void

    var body: some View {
        let typed = text.trimmingCharacters(in: .whitespaces)
        let suggestions = focus.wrappedValue && !typed.isEmpty ? (suggest?(typed) ?? []) : []
        VStack(alignment: .leading, spacing: 8) {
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
                    .macSuggestions(suggestions)
                    .onSubmit(submit)
            }
            #if os(iOS)
            if !suggestions.isEmpty {
                // Tap one to add it straight away.
                SuggestionChips(suggestions: suggestions) { picked in
                    text = picked
                    submit()
                }
                .padding(.leading, 32)
            }
            #endif
        }
    }

    private func submit() {
        if suggest != nil { Autocomplete.recordUse(text) }
        onSubmit()
        #if os(iOS)
        // Any added item (Return or a tapped suggestion) closes the keyboard (owner, 2026-12-22).
        closeKeyboard()
        // Again once the list has redrawn, in case the update gave the field its focus back.
        Task { closeKeyboard() }
        #else
        focus.wrappedValue = true // Mac: ready for the next item
        #endif
    }

    #if os(iOS)
    private func closeKeyboard() {
        focus.wrappedValue = false
        UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
    }
    #endif
}

/// The top of a screen that stays put while the rest scrolls (owner's ask, 2026-12-22): the masthead, the add field
/// and the main button, on the page color with a hairline under it. Use .frozenTop { … }.
struct FrozenHeader<Content: View>: View {
    @ViewBuilder let content: Content

    var body: some View {
        VStack(alignment: .leading, spacing: 10) { content }
            .padding(.horizontal, 20)
            .padding(.top, 6)
            .padding(.bottom, 12)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Theme.page)
            .overlay(alignment: .bottom) { Rectangle().fill(.separator).frame(height: 1) } // a bare Divider here drew a vertical line on the Mac
    }
}

extension View {
    /// A FrozenHeader above this screen's list. A plain stack, not .safeAreaInset: on the Mac a List under an
    /// inset showed a blank gap the header's height on first load (2026-12-22).
    func frozenTop<Header: View>(@ViewBuilder _ header: () -> Header) -> some View {
        VStack(spacing: 0) {
            FrozenHeader { header() }
            self
        }
    }

    /// The add field as a card, for a FrozenHeader (it was a List row before).
    func addFieldCard() -> some View {
        padding(.horizontal, 14)
            .padding(.vertical, 11)
            .background(Theme.card, in: .rect(cornerRadius: 14))
    }
}

/// Autocomplete on iPhone: suggestions as chips under the field, scrolling sideways.
struct SuggestionChips: View {
    let suggestions: [String]
    let onPick: (String) -> Void

    var body: some View {
        ScrollView(.horizontal) {
            HStack(spacing: 6) {
                ForEach(suggestions, id: \.self) { suggestion in
                    Button { onPick(suggestion) } label: {
                        Text(suggestion)
                            .font(.subheadline.weight(.medium))
                            .foregroundStyle(.primary)
                            .padding(.horizontal, 12)
                            .padding(.vertical, 6)
                            .background(Theme.saffron.opacity(0.14), in: .capsule)
                    }
                    .buttonStyle(.plain)
                    .accessibilityHint("Adds \(suggestion)")
                }
            }
        }
        .scrollIndicators(.hidden)
    }
}

extension View {
    /// Autocomplete on the Mac: the system's dropdown under the field (↓ and Return, or Tab, to pick).
    @ViewBuilder
    func macSuggestions(_ suggestions: [String]) -> some View {
        #if os(macOS)
        textInputSuggestions {
            ForEach(suggestions, id: \.self) { Text($0).textInputCompletion($0) }
        }
        #else
        self
        #endif
    }
}

/// The navigation for Tonight and Recipes: a regular stack on every device. (A Mac list | recipe split view was
/// tried on 2026-12-19 and reverted: tapping a recipe in the list didn't open it.)
struct AdaptiveNavigation<Content: View>: View {
    var placeholder = "Pick a Dish"
    @ViewBuilder var content: Content

    var body: some View {
        #if os(macOS)
        // On the Mac the content area next to the sidebar holds the one navigation stack (ContentView.root):
        // a stack per section, swapped inside the split view, crashed SwiftUI (AttributeGraph "invalid type ID").
        content
        #else
        NavigationStack { content }
        #endif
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
        case "woodmans": .teal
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


extension EnvironmentValues {
    /// Whether this screen's section is the one showing. The Mac keeps all three sections alive (only the visible
    /// one takes clicks), so hidden ones use this to keep their toolbar items out of the shared window toolbar.
    @Entry var sectionActive: Bool = true
}

extension View {
    /// A screen's title inside a section. On iPhone it is the navigation title. On the Mac the window's title is the
    /// selected section's name, set once in ContentView: the Mac keeps all three sections alive, and titles from the
    /// hidden ones would otherwise fight over the one window title (and blank it).
    @ViewBuilder
    func sectionTitle(_ title: String) -> some View {
        #if os(macOS)
        self
        #else
        navigationTitle(title)
        #endif
    }

    /// A top-level screen on iPhone: the app's logo and name top left instead of the tab's name.
    /// The name is still the screen's title, for back buttons and VoiceOver. `compact` shows the logo only
    /// (Kitchen, whose bar also holds the List / At Home / Staples switch). The Mac shows the brand once,
    /// in the window's toolbar (ContentView).
    @ViewBuilder
    func brandTitle(_ title: String, compact: Bool = false) -> some View {
        #if os(macOS)
        self
        #else
        navigationTitle(title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) { BrandMark(compact: compact) }
                    .sharedBackgroundVisibility(.hidden)
                if !compact {
                    // Takes the title's place in the middle of the bar, so the tab's name isn't shown twice.
                    ToolbarItem(placement: .principal) { Color.clear.frame(width: 1, height: 1).accessibilityHidden(true) }
                }
            }
        #endif
    }
}

extension ToolbarItemPlacement {
    /// A screen's buttons, on the right of the bar. On the Mac `.primaryAction` sits at the leading edge, right
    /// beside the logo and name, so there it's `.automatic` (the trailing side); on iPhone it's `.primaryAction`.
    static var trailingActions: ToolbarItemPlacement {
        #if os(macOS)
        .automatic
        #else
        .primaryAction
        #endif
    }
}

/// Today's date in the top bar, left of a screen's buttons (Tonight, Kitchen): "Tue, Dec 22" on the Mac,
/// "Dec 22" on iPhone, whose bar is narrow. `highlight` (a new Top 10 on Tonight) shows it in saffron.
struct TodayLabel: View {
    var highlight = false

    var body: some View {
        #if os(macOS)
        let style = Date.FormatStyle.dateTime.weekday(.abbreviated).month(.abbreviated).day()
        #else
        let style = Date.FormatStyle.dateTime.month(.abbreviated).day()
        #endif
        Text(Date.now.formatted(style))
            .font(.subheadline.weight(.semibold))
            .foregroundStyle(highlight ? Theme.saffron : .secondary)
            .lineLimit(1)
            .fixedSize()
            .help(highlight ? "A new Top 10 tonight" : "Today")
            .accessibilityLabel(Date.now.formatted(date: .complete, time: .omitted))
    }
}

/// The app's logo and name, top left on every main screen.
struct BrandMark: View {
    var compact = false
    @ScaledMetric(relativeTo: .title3) private var size: CGFloat = 28

    var body: some View {
        HStack(spacing: 8) {
            Image("Logo")
                .resizable()
                .scaledToFit()
                .frame(width: size, height: size)
                .clipShape(.rect(cornerRadius: size * 0.24, style: .continuous))
            if !compact {
                Text("Foooood")
                    .font(.title3.weight(.bold))
                    .fontDesign(.serif)
                    .foregroundStyle(.primary)
                    .lineLimit(1)
                    .fixedSize()
            }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Foooood")
        .accessibilityAddTraits(.isHeader)
    }
}
