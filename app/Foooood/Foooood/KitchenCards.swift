//
//  KitchenCards.swift
//  Foooood
//
//  How the Kitchen screens (List, At Home, Staples) lay out their items: a plain list, a list grouped by category,
//  or one card per category (owner's ask, 2026-12-23). Tapping a card opens a page with that category's items, using
//  the same rows as the lists, so swipes, prices and buttons work there too.
//

import SwiftUI

enum KitchenLayout: String, CaseIterable, Identifiable {
    case list, sections, cards
    var id: Self { self }

    var symbol: String {
        switch self {
        case .list: "list.bullet"
        case .sections: "square.grid.3x1.below.line.grid.1x2"
        case .cards: "square.grid.2x2"
        }
    }

    /// Grouped by category, so the items' store sections are needed.
    var isGrouped: Bool { self != .list }

    /// The layout before one is picked here: what the older on/off "group by category" button was set to.
    static func initial(_ oldKey: String) -> KitchenLayout {
        UserDefaults.standard.bool(forKey: oldKey) ? .sections : .list
    }
}

/// The toolbar's layout menu. Its icon is the layout in use.
struct KitchenLayoutMenu: View {
    @Binding var layout: KitchenLayout
    var listTitle = "Plain List"
    var sectionsTitle = "By Category"

    var body: some View {
        Menu("Layout", systemImage: layout.symbol) {
            Picker("Layout", selection: $layout.animation()) {
                Label(listTitle, systemImage: KitchenLayout.list.symbol).tag(KitchenLayout.list)
                Label(sectionsTitle, systemImage: KitchenLayout.sections.symbol).tag(KitchenLayout.sections)
                Label("Category Cards", systemImage: KitchenLayout.cards.symbol).tag(KitchenLayout.cards)
            }
            .pickerStyle(.inline)
            .labelsHidden()
        }
        .help("Show a list, a list by category, or a card for each category")
    }
}

/// The category whose card is open. Its own type, so it can't be mistaken for the List's item links (Strings).
struct OpenCategory: Hashable {
    let id: String
    var section: StoreSection? { StoreSection(rawValue: id) }
}

extension StoreSection {
    var color: Color {
        switch self {
        case .produce, .household: Theme.herb
        case .dairy, .frozen, .drinks: .blue
        case .bakery, .grains, .oils: Theme.gold
        case .spices: Theme.chili
        case .lentils, .pantry, .snacks, .other: Theme.saffron
        }
    }
}

/// The cards, as a section with one row in a screen's List. Buttons, not NavigationLinks: a List row
/// with several links in it opened all of them on one tap, even with the plain button style (tried 2026-12-23).
struct CategoryCardGrid<Item>: View {
    let groups: [StoreSections.Group<Item>]
    @Binding var open: OpenCategory?
    let name: (Item) -> String
    /// A short note in the card's corner ("2 use soon"); nil shows none.
    var note: (([Item]) -> String?)?
    var noteColor: Color = Theme.chili
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        Section {
            LazyVGrid(columns: CategoryCard.columns(typeSize), spacing: 12) {
                ForEach(groups) { group in
                    Button { open = OpenCategory(id: group.id) } label: { card(group) }
                        .buttonStyle(.plain)
                }
            }
        }
        .listRowBackground(Color.clear)
        .listRowInsets(EdgeInsets(top: 4, leading: 0, bottom: 4, trailing: 0))
        .listRowSeparator(.hidden)
    }

    private func card(_ group: StoreSections.Group<Item>) -> some View {
        CategoryCard(title: group.title, symbol: group.symbol, color: group.section?.color ?? .secondary,
                     count: group.items.count, names: group.items.map(name),
                     note: note.map { $0(group.items) ?? "" }, noteColor: noteColor)
    }
}

/// One category: icon, how many items, its name and a few of its items. Kitchen and Shopping use the same card.
struct CategoryCard: View {
    let title: String
    let symbol: String
    let color: Color
    let count: Int
    let names: [String]
    /// Nil: no line for it. Empty: the line stays, blank, so every card in the grid is the same height.
    var note: String?
    var noteColor: Color = Theme.chili

    /// The grid the cards sit in.
    static func columns(_ typeSize: DynamicTypeSize) -> [GridItem] {
        #if os(macOS)
        [GridItem(.adaptive(minimum: 200, maximum: 320), spacing: 14)]
        #else
        // One card per row at the largest text sizes.
        [GridItem(.adaptive(minimum: typeSize.isAccessibilitySize ? 280 : 150), spacing: 12)]
        #endif
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(alignment: .top) {
                Image(systemName: symbol)
                    .font(.title3.weight(.semibold))
                    .foregroundStyle(color)
                    .frame(width: 42, height: 42)
                    .background(color.opacity(0.14), in: .rect(cornerRadius: 12, style: .continuous))
                    .accessibilityHidden(true)
                Spacer(minLength: 4)
                Text(count.formatted())
                    .font(.title2.weight(.bold).monospacedDigit())
                    .fontDesign(.serif)
                    .foregroundStyle(color)
            }
            Text(title)
                .dishTitle(.headline)
                .foregroundStyle(.primary)
                .lineLimit(1)
                .minimumScaleFactor(0.75)
                .padding(.top, 2)
            Text(names.map { $0.capitalized(with: .current) }.joined(separator: ", "))
                .font(.caption)
                .foregroundStyle(.secondary)
                .lineLimit(2, reservesSpace: true)
                .multilineTextAlignment(.leading)
            if let note {
                Text(note.isEmpty ? " " : note)
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(noteColor)
                    .lineLimit(1)
            }
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Theme.card, in: .rect(cornerRadius: 18, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 18, style: .continuous).strokeBorder(.primary.opacity(0.06)))
        .contentShape(.rect(cornerRadius: 18))
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("\(title), \(count) item\(count == 1 ? "" : "s")" + (note.map { $0.isEmpty ? "" : ", \($0)" } ?? ""))
        .accessibilityHint("Shows the items in \(title)")
    }
}

/// An opened card: the category's items in the screen's own rows. Goes back to the cards once nothing is left in it.
private struct CategoryPage<Rows: View>: View {
    let category: OpenCategory
    let count: Int
    @ViewBuilder let rows: Rows
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        List {
            Section {
                rows
            } header: {
                #if os(iOS)
                // The bar already shows the category's name.
                Text("\(count) item\(count == 1 ? "" : "s")")
                #endif
            }
        }
        .onChange(of: count) { if count == 0 { dismiss() } }
        .onChange(of: AppRouter.shared.addItemRequest) { dismiss() } // ⌘N: the add field is on the main page
        .themedList()
        #if os(macOS)
        // Not a section header: the first one leaves a gap under the Mac's toolbar.
        .frozenTop {
            SectionHeading(title: category.section?.title ?? "Sorting…", count: count,
                           color: category.section?.color ?? .secondary, symbol: category.section?.symbol ?? "hourglass")
        }
        #endif
        .sectionTitle(category.section?.title ?? "Sorting…")
        #if os(iOS)
        .navigationBarTitleDisplayMode(.inline)
        #endif
    }
}

extension View {
    /// What a card opens. Rows in it must open further pages with NavigationLink { destination }, not
    /// NavigationLink(value:): a value's page went underneath the category instead of on top of it.
    func categoryPage<Item, Rows: View>(_ open: Binding<OpenCategory?>, groups: [StoreSections.Group<Item>],
                                        @ViewBuilder rows: @escaping ([Item]) -> Rows) -> some View {
        navigationDestination(item: open) { category in
            let items = groups.first { $0.id == category.id }?.items ?? []
            CategoryPage(category: category, count: items.count) { rows(items) }
        }
    }
}
