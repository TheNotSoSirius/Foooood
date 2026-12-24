//
//  CatalogView.swift
//  Foooood
//
//  The Shopping tab: one row per basic item ("onion", "apple", "mango") with each store's cheapest price for it —
//  from every fruit, vegetable and herb at Aldi and Woodman's (read daily), Jewel and Walmart produce (Update Prices),
//  watch-list products, receipts and this week's flyer deals. Tap a row for its kinds ("yellow onion", "red onion")
//  and every product inside each. Add to List adds the item ("onion"), a kind, or one exact product.
//  The server groups products by asking Claude once per product name (until then, by the name's own words).
//

import SwiftData
import SwiftUI

struct CatalogResponse: Decodable, Sendable {
    struct Store: Decodable, Hashable, Identifiable, Sendable {
        let storeId: String
        let name: String
        let items: Int
        var id: String { storeId }
    }
    let items: [CatalogItem]
    let stores: [Store]
    let products: Int?
    /// Products not yet sorted into items by the server (they're grouped by their own words meanwhile).
    let unnamed: Int?
}

struct CatalogItem: Decodable, Hashable, Identifiable, Sendable {
    struct StoreBest: Decodable, Hashable, Identifiable, Sendable {
        let storeId: String
        let storeName: String
        let best: StoreMatch
        var id: String { storeId }
    }
    let item: String
    let section: String
    /// Each store's best buy, cheapest first.
    let stores: [StoreBest]
    /// Every product behind it, cheapest per unit first. Empty for a row: its kinds hold the products.
    let options: [StoreMatch]
    /// A row's kinds ("yellow onion", "red onion"), most products first.
    let varieties: [CatalogItem]?
    /// A photo for the card: a product in it, from its store's listing.
    let image: String?
    var id: String { item }

    var kinds: [CatalogItem] { varieties ?? [self] }
    var productCount: Int { varieties?.reduce(0) { $0 + $1.options.count } ?? options.count }

    /// "Yellow onion"
    var title: String { item.prefix(1).uppercased() + item.dropFirst() }
}

enum CatalogSection: String, CaseIterable, Identifiable {
    case produce = "Produce", vegetables = "Vegetables", fruits = "Fruits", herbs = "Herbs"
    case dairy = "Dairy & Eggs", bakery = "Bakery", iceCream = "Ice Cream"
    case pantry = "Pantry", breakfast = "Breakfast", deli = "Deli", frozen = "Frozen", snacks = "Snacks", drinks = "Drinks"
    case all = "Everything"
    /// One card per category instead of the items themselves (owner's ask, 2026-12-23).
    case cards = "Category Cards"
    var id: String { rawValue }

    func contains(_ section: String) -> Bool {
        switch self {
        case .produce: return ["vegetables", "fruits", "herbs", "produce"].contains(section)
        case .vegetables: return section == "vegetables"
        case .fruits: return section == "fruits"
        case .herbs: return section == "herbs"
        case .dairy: return section == "dairy"
        case .bakery: return section == "bakery"
        case .iceCream: return section == "icecream"
        case .pantry: return section == "pantry" || section == "other"
        case .breakfast: return section == "breakfast"
        case .deli: return section == "deli"
        case .frozen: return section == "frozen"
        case .snacks: return section == "snacks"
        case .drinks: return section == "drinks"
        case .all, .cards: return true
        }
    }
}

/// The categories the server sorts products into, in the order they're shown.
enum ShopCategory: String, CaseIterable, Identifiable, Hashable {
    case vegetables, fruits, herbs, dairy, bakery, icecream, produce, pantry, breakfast, deli, frozen, snacks, drinks, other
    var id: Self { self }

    var title: String {
        switch self {
        case .vegetables: "Vegetables"
        case .fruits: "Fruits"
        case .herbs: "Herbs"
        case .dairy: "Dairy & Eggs"
        case .bakery: "Bakery"
        case .icecream: "Ice Cream"
        case .produce: "Produce Deals"
        case .pantry: "Pantry"
        case .breakfast: "Breakfast"
        case .deli: "Deli"
        case .frozen: "Frozen"
        case .snacks: "Snacks & Candy"
        case .drinks: "Drinks"
        case .other: "More"
        }
    }

    var symbol: String {
        switch self {
        case .vegetables: "carrot"
        case .fruits: "basket"
        case .herbs: "leaf"
        case .dairy: "cup.and.saucer"
        case .bakery: "birthday.cake"
        case .icecream: "snowflake.circle"
        case .produce: "tag"
        case .pantry: "cabinet"
        case .breakfast: "sun.horizon"
        case .deli: "fork.knife"
        case .frozen: "snowflake"
        case .snacks: "popcorn"
        case .drinks: "waterbottle"
        case .other: "ellipsis.circle"
        }
    }

    var color: Color {
        switch self {
        case .vegetables, .herbs: Theme.herb
        case .fruits, .produce: Theme.chili
        case .dairy, .frozen, .drinks: .blue
        case .bakery, .breakfast: Theme.gold
        case .icecream: .pink
        case .pantry, .deli, .snacks, .other: Theme.saffron
        }
    }
}

enum CatalogSort: String, CaseIterable, Identifiable {
    case name = "Name", cheapest = "Cheapest per lb"
    var id: String { rawValue }
}

/// What one option costs in comparable terms: "$0.89/lb", "$0.75 ea", else its price ("3 for $1").
func compareText(_ m: StoreMatch) -> String {
    let p = compareParts(m)
    return p.unit.map { "\(p.value)\($0)" } ?? p.value
}

/// The comparable price split for big type: ("$0.89", "/lb"), ("$0.75", " ea"), or ("3 for $1", nil).
func compareParts(_ m: StoreMatch) -> (value: String, unit: String?) {
    if let unit = m.unitPrice, let basis = m.unitBasis {
        switch basis {
        case "kg": return (StoreMatch.money(unit * 0.453592), "/lb")
        case "l": return (StoreMatch.money(unit), "/l")
        case "each": return (StoreMatch.money(unit), " ea")
        default: break
        }
    }
    return (m.priceText, nil)
}

/// The number used to compare one store's best with another's (per lb for weight, per each, else the price).
func compareValue(_ m: StoreMatch) -> Double {
    if let unit = m.unitPrice, m.unitBasis != nil { return unit }
    return m.price / max(m.quantity, 1)
}

/// A picture for an item: produce emoji by keyword (most specific first), else nil.
enum ProduceArt {
    private static let table: [(String, String)] = [
        ("sweet potato", "🍠"), ("green onion", "🧅"), ("scallion", "🧅"), ("onion", "🧅"), ("shallot", "🧅"), ("garlic", "🧄"),
        ("ginger", "🫚"), ("potato", "🥔"), ("carrot", "🥕"), ("tomatillo", "🍅"), ("tomato", "🍅"), ("bell pepper", "🫑"),
        ("chili", "🌶️"), ("jalapeno", "🌶️"), ("jalapeño", "🌶️"), ("serrano", "🌶️"), ("habanero", "🌶️"), ("pepper", "🌶️"),
        ("cucumber", "🥒"), ("pickle", "🥒"), ("zucchini", "🥒"), ("squash", "🎃"), ("pumpkin", "🎃"), ("eggplant", "🍆"),
        ("broccoli", "🥦"), ("cauliflower", "🥦"), ("cabbage", "🥬"), ("lettuce", "🥬"), ("spinach", "🥬"), ("kale", "🥬"),
        ("chard", "🥬"), ("greens", "🥬"), ("arugula", "🥬"), ("bok choy", "🥬"), ("salad", "🥗"), ("corn", "🌽"),
        ("mushroom", "🍄"), ("pea", "🫛"), ("bean", "🫘"), ("okra", "🫛"), ("asparagus", "🌱"), ("celery", "🥬"),
        ("avocado", "🥑"), ("olive", "🫒"), ("apple", "🍎"), ("pear", "🍐"), ("banana", "🍌"), ("plantain", "🍌"),
        ("mango", "🥭"), ("pineapple", "🍍"), ("coconut", "🥥"), ("kiwi", "🥝"), ("grapefruit", "🍊"), ("orange", "🍊"),
        ("mandarin", "🍊"), ("clementine", "🍊"), ("tangerine", "🍊"), ("lemon", "🍋"), ("lime", "🍋"), ("grape", "🍇"),
        ("strawberr", "🍓"), ("blueberr", "🫐"), ("raspberr", "🍓"), ("blackberr", "🫐"), ("berry", "🫐"), ("cherr", "🍒"),
        ("peach", "🍑"), ("nectarine", "🍑"), ("plum", "🍑"), ("apricot", "🍑"), ("watermelon", "🍉"), ("melon", "🍈"),
        ("cantaloupe", "🍈"), ("honeydew", "🍈"), ("pomegranate", "🍎"), ("date", "🌴"), ("fig", "🟣"),
        ("cilantro", "🌿"), ("coriander", "🌿"), ("mint", "🌿"), ("basil", "🌿"), ("parsley", "🌿"), ("dill", "🌿"),
        ("herb", "🌿"), ("rosemary", "🌿"), ("thyme", "🌿"), ("curry lea", "🌿"), ("radish", "🥕"), ("beet", "🥕"),
        ("turnip", "🥕"), ("rice", "🍚"), ("dal", "🫘"), ("lentil", "🫘"), ("flour", "🌾"), ("atta", "🌾"), ("bread", "🍞"),
        ("milk", "🥛"), ("yogurt", "🥛"), ("paneer", "🧀"), ("cheese", "🧀"), ("butter", "🧈"), ("ghee", "🧈"), ("egg", "🥚"),
        ("nut", "🥜"), ("almond", "🥜"), ("cashew", "🥜"), ("tofu", "🧊"), ("oil", "🫗"),
    ]

    static func emoji(for item: String) -> String? {
        let name = item.lowercased()
        return table.first { name.contains($0.0) }?.1
    }
}

struct CatalogView: View {
    let api: APIClient
    @Environment(\.sectionActive) private var sectionActive
    @Environment(\.modelContext) private var context
    @Query(filter: #Predicate<ShoppingItem> { !$0.bought }) private var listItems: [ShoppingItem]
    @State private var phase: LoadPhase<CatalogResponse> = .idle
    @State private var query = ""
    @AppStorage(CollapsedSections.storageKey) private var collapsed = CollapsedSections()
    @AppStorage("catalogSection") private var section: CatalogSection = .produce
    @AppStorage("catalogSort") private var sort: CatalogSort = .name
    @State private var storeFilter: String?
    @State private var added = 0
    @Environment(\.dynamicTypeSize) private var typeSize

    private var onList: Set<String> { Set(listItems.map(\.key)) }

    private var columns: [GridItem] {
        #if os(macOS)
        [GridItem(.adaptive(minimum: 230, maximum: 320), spacing: 14)]
        #else
        [GridItem(.adaptive(minimum: 160, maximum: 260), spacing: 12)]
        #endif
    }

    var body: some View {
        AdaptiveNavigation {
            content
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .background(Theme.page)
                .brandTitle("Shopping")
                #if os(iOS)
                .searchable(text: $query, prompt: "Okra, mango, basmati…")
                .searchSuggestions {
                    let typed = query.trimmingCharacters(in: .whitespaces)
                    if !typed.isEmpty {
                        ForEach(Autocomplete.catalog(typed), id: \.self) { Text($0).searchCompletion($0) }
                    }
                }
                #endif
                // Filters live in the top bar as two menus ("Produce ▾", "All stores ▾"), so the page is all cards
                // (owner's pick, option C, 2026-12-21). Guarded by sectionActive: the Mac keeps hidden tabs alive.
                .toolbar { if sectionActive {
                    #if os(macOS)
                    ToolbarSpacer(.flexible) // pushes the buttons to the right edge, away from the logo
                    ToolbarItem(placement: .trailingActions) { typeMenu }
                    ToolbarItem(placement: .trailingActions) { storeMenu }
                    ToolbarItem(placement: .trailingActions) { macSearchField }
                    ToolbarItem(placement: .trailingActions) { sortMenu }
                    ToolbarItem(placement: .trailingActions) { UpdatePricesButton() }
                    #else
                    // Top left is the app's logo and name now, so the two menus sit on the right.
                    ToolbarItem(placement: .topBarTrailing) { typeMenu }
                    ToolbarItem(placement: .topBarTrailing) { storeMenu }
                    ToolbarItem(placement: .topBarTrailing) {
                        // Sort and Update Prices share one menu on the iPhone, so the bar doesn't overflow.
                        Menu {
                            Picker("Sort", selection: $sort) {
                                ForEach(CatalogSort.allCases) { Text($0.rawValue).tag($0) }
                            }
                            // No hover on iPhone: the Jewel & Walmart status sits with its button in this menu.
                            Section("Jewel & Walmart") {
                                ForEach(PriceUpdater.shared.statusLines, id: \.self) { Text($0) }
                                Button("Update Jewel & Walmart Prices", systemImage: "arrow.triangle.2.circlepath") {
                                    Task { await PriceUpdater.shared.request() }
                                }
                                .disabled(PriceUpdater.shared.isWorking)
                            }
                        } label: {
                            Label("More", systemImage: "ellipsis")
                                .overlay(alignment: .topTrailing) { StatusDot() }
                        }
                    }
                    #endif
                } }
                .navigationDestination(for: CatalogItem.self) { item in
                    CatalogItemView(item: item, api: api)
                }
                .navigationDestination(for: ShopCategory.self) { categoryPage($0) }
                .refreshable { await load() }
                .sensoryFeedback(.success, trigger: added)
        }
        .task {
            await PriceUpdater.shared.load() // how the last Jewel/Walmart read went
            if case .idle = phase { await load() }
        }
        // New Jewel/Walmart prices came in from Update Prices: show them.
        .onChange(of: PriceUpdater.shared.savedCount) { Task { await load() } }
    }

    // MARK: Filters (top-bar menus)

    private var horizontalPadding: CGFloat {
        #if os(macOS)
        20
        #else
        16
        #endif
    }

    private var stores: [CatalogResponse.Store] {
        if case .loaded(let response) = phase { return response.stores }
        return []
    }

    /// The section's name in the top bar: short on iPhone, so the store menu keeps its place beside it.
    private var barTitle: String {
        #if os(macOS)
        section == .cards ? "Categories" : section.rawValue
        #else
        switch section {
        case .vegetables: "Veggies"
        case .dairy: "Dairy"
        case .all: "All"
        case .cards: "Cards"
        default: section.rawValue
        }
        #endif
    }

    /// "Produce ▾": which kinds of items to show.
    private var typeMenu: some View {
        Menu {
            Picker("Show", selection: $section) {
                Label(CatalogSection.cards.rawValue, systemImage: "square.grid.2x2").tag(CatalogSection.cards)
                Divider()
                ForEach(CatalogSection.allCases.filter { $0 != .cards }) { Text($0.rawValue).tag($0) }
            }
            .pickerStyle(.inline)
        } label: {
            menuLabel(barTitle)
        }
        .menuIndicator(.hidden) // menuLabel draws the one chevron (the system's own made two)
        .help("Which items to show")
        .accessibilityLabel("Show \(section.rawValue)")
    }

    private var storeName: String? {
        storeFilter.flatMap { id in stores.first { $0.storeId == id }?.name }
    }

    /// A search without results, or a section whose prices haven't arrived (nobody searched, so don't say so).
    @ViewBuilder private func emptyMessage(_ category: String?) -> some View {
        if !query.isEmpty {
            ContentUnavailableView.search(text: query)
        } else {
            let what = category.map { "\($0) Prices" } ?? "Prices"
            ContentUnavailableView {
                Label(storeName.map { "No \(what) at \($0) Yet" } ?? "No \(what) Yet", systemImage: "cart")
            } description: {
                Text("They appear once the stores have been read and every product is checked to be meat-free.")
            } actions: {
                if storeFilter != nil {
                    Button("Show All Stores") { storeFilter = nil }
                }
            }
        }
    }

    /// "All stores ▾" / "Woodman's ▾": one store, or every store. On iPhone a storefront icon (filled in the store's
    /// color when one is picked): with the name in it the bar overflowed, and iOS hid this menu inside ⋯.
    private var storeMenu: some View {
        let name = storeName ?? "All stores"
        return Menu {
            Picker("Store", selection: $storeFilter) {
                Text("All stores").tag(String?.none)
                ForEach(stores) { store in
                    Text("\(store.name)  ·  \(store.items)").tag(Optional(store.storeId))
                }
            }
            .pickerStyle(.inline)
        } label: {
            #if os(macOS)
            HStack(spacing: 5) {
                if let id = storeFilter {
                    Circle().fill(StoreBadge.color(id)).frame(width: 8, height: 8)
                }
                menuLabel(name)
            }
            #else
            Image(systemName: storeFilter == nil ? "storefront" : "storefront.fill")
                .foregroundStyle(storeFilter.map { StoreBadge.color($0) } ?? .primary)
            #endif
        }
        .menuIndicator(.hidden) // menuLabel draws the one chevron (the system's own made two)
        .help("Show one store's prices")
        .accessibilityLabel("Store: \(name)")
    }

    private func menuLabel(_ title: String) -> some View {
        HStack(spacing: 4) {
            Text(title).fontWeight(.semibold).lineLimit(1)
                #if os(iOS)
                .font(.subheadline)
                #endif
            Image(systemName: "chevron.down").font(.caption2.weight(.bold)).foregroundStyle(.secondary)
        }
        .fixedSize()
    }

    private var sortMenu: some View {
        Menu("Sort", systemImage: "arrow.up.arrow.down") {
            Picker("Sort", selection: $sort) {
                ForEach(CatalogSort.allCases) { Text($0.rawValue).tag($0) }
            }
            .pickerStyle(.inline)
        }
        .help("Sort by name or by the cheapest price per pound")
    }

    #if os(macOS)
    /// The Mac's search field, in the toolbar next to the filter menus.
    private var macSearchField: some View {
        HStack(spacing: 6) {
            Image(systemName: "magnifyingglass").foregroundStyle(.secondary)
            TextField("Okra, mango, basmati…", text: $query).textFieldStyle(.plain)
                .macSuggestions(query.trimmingCharacters(in: .whitespaces).isEmpty ? [] : Autocomplete.catalog(query))
            if !query.isEmpty {
                Button("Clear", systemImage: "xmark.circle.fill") { query = "" }
                    .labelStyle(.iconOnly).buttonStyle(.plain).foregroundStyle(.secondary)
            }
        }
        .padding(.horizontal, 10)
        .frame(width: 210)
    }
    #endif

    // MARK: Content

    @ViewBuilder
    private var content: some View {
        switch phase {
        case .idle, .loading:
            ProgressView("Loading prices…")
        case .failed(let message):
            ContentUnavailableView {
                Label("Couldn't Load Prices", systemImage: "cart.badge.questionmark")
            } description: {
                Text(message)
            } actions: {
                Button("Try Again") { Task { await load() } }.buttonStyle(.borderedProminent)
            }
        case .loaded(let response):
            let shown = visible(response.items)
            if response.items.isEmpty {
                ContentUnavailableView("No Prices Yet", systemImage: "cart",
                                       description: Text("Prices appear after the collector's daily run, or tap Update Prices for Jewel and Walmart."))
            } else {
                ScrollViewReader { scroller in ScrollView {
                    LazyVStack(alignment: .leading, spacing: 18, pinnedViews: [.sectionHeaders]) {
                        if let unnamed = response.unnamed, unnamed > 0 {
                            sortingNote(unnamed)
                        }
                        if shown.isEmpty {
                            // Nothing matches: say so, and keep the filters above usable.
                            emptyMessage(section == .all || section == .cards ? nil : section.rawValue)
                                .frame(maxWidth: .infinity)
                                .padding(.top, 40)
                        }
                        let groups = sections(shown)
                        // Folding only helps between categories: a search, or one category picked in the menu, is always open.
                        let canFold = query.isEmpty && groups.count > 1
                        // A search shows the items it found, not the categories they're in.
                        if section == .cards && query.isEmpty {
                            categoryCards(groups).guideTarget(.shopping)
                        } else { ForEach(groups) { group in
                            let isOpen = !canFold || !collapsed.contains(group.foldID)
                            Section {
                                if isOpen { itemGrid(group.items).guideTarget(group.id == groups.first?.id ? .shopping : nil) }
                            } header: {
                                if canFold {
                                    Button {
                                        guard isOpen else {
                                            withAnimation { collapsed.toggle(group.foldID) }
                                            return
                                        }
                                        // Folding from halfway down: go back to where the category starts first, while
                                        // its cards are still there, or the page lands in the middle of the next one.
                                        scroller.scrollTo(group.id, anchor: .top)
                                        Task { @MainActor in
                                            withAnimation { collapsed.toggle(group.foldID) }
                                        }
                                    } label: {
                                        sectionHeader(group.title, count: group.items.count, isOpen: isOpen)
                                    }
                                    .buttonStyle(.plain)
                                    .accessibilityAddTraits(.isHeader)
                                    .accessibilityValue(isOpen ? "Expanded" : "Collapsed")
                                } else {
                                    sectionHeader(group.title, count: group.items.count)
                                }
                            }
                        } }
                    }
                    .padding(.bottom, 24)
                } }
            }
        }
    }

    private func itemGrid(_ items: [CatalogItem]) -> some View {
        LazyVGrid(columns: columns, alignment: .leading, spacing: 14) {
            ForEach(items) { item in
                NavigationLink(value: item) {
                    ItemCard(item: item, listed: onList.contains(ShoppingKey.make(item.item))) { add(item) }
                }
                .buttonStyle(.plain)
                .contextMenu {
                    Button("Add to List", systemImage: "cart.badge.plus") { add(item) }
                        .disabled(onList.contains(ShoppingKey.make(item.item)))
                }
            }
        }
        .padding(.horizontal, horizontalPadding)
    }

    // MARK: Category cards

    private func categoryCards(_ groups: [CardGroup]) -> some View {
        LazyVGrid(columns: CategoryCard.columns(typeSize), spacing: 12) {
            ForEach(groups) { group in
                NavigationLink(value: group.category) {
                    CategoryCard(title: group.title, symbol: group.category.symbol, color: group.category.color,
                                 count: group.items.count, names: wellKnown(group.items))
                }
                .buttonStyle(.plain)
            }
        }
        .padding(.horizontal, horizontalPadding)
        .padding(.top, 14)
    }

    /// The items with the most products behind them ("Onion, Tomato, Potato"): they say more than the first few by name.
    private func wellKnown(_ items: [CatalogItem]) -> [String] {
        items.map { ($0.item, $0.productCount) }.sorted { $0.1 > $1.1 }.prefix(4).map(\.0)
    }

    /// An opened card: that category's items, with the store and sort menus still at hand.
    private func categoryPage(_ category: ShopCategory) -> some View {
        var items: [CatalogItem] = []
        if case .loaded(let response) = phase { items = visible(response.items.filter { $0.section == category.rawValue }) }
        return ScrollView {
            if items.isEmpty {
                emptyMessage(category.title)
                    .frame(maxWidth: .infinity)
                    .padding(.top, 40)
            } else {
                itemGrid(items)
                    .padding(.vertical, 14)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Theme.page)
        #if os(macOS)
        .frozenTop {
            SectionHeading(title: category.title, count: items.count, color: category.color, symbol: category.symbol)
        }
        #else
        .navigationBarTitleDisplayMode(.inline)
        #endif
        .sectionTitle(category.title)
        .toolbar { if sectionActive {
            #if os(macOS)
            ToolbarSpacer(.flexible)
            #endif
            ToolbarItem(placement: .trailingActions) { storeMenu }
            ToolbarItem(placement: .trailingActions) { sortMenu }
        } }
        .refreshable { await load() }
    }

    private func sortingNote(_ unnamed: Int) -> some View {
        Label("Sorting \(unnamed.formatted()) new products into items. Some rows may look odd for a few hours.",
              systemImage: "sparkles")
            .font(.footnote)
            .foregroundStyle(.secondary)
            .padding(.horizontal, 14).padding(.vertical, 10)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Theme.card, in: .rect(cornerRadius: 12))
            .padding(.horizontal, 20)
            .padding(.top, 12)
    }

    /// "VEGETABLES  120" pinned while its cards scroll by.
    /// `isOpen`: nil when the category can't be folded (no arrow).
    private func sectionHeader(_ title: String, count: Int, isOpen: Bool? = nil) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            Text(title).dishTitle(.title2)
            Text("\(count)").font(.subheadline.weight(.semibold).monospacedDigit()).foregroundStyle(Theme.saffron)
            Spacer()
            if let isOpen {
                Image(systemName: "chevron.down")
                    .font(.footnote.weight(.semibold))
                    .foregroundStyle(.secondary)
                    .rotationEffect(.degrees(isOpen ? 0 : -90))
                    .accessibilityHidden(true)
            }
        }
        .padding(.horizontal, 20)
        .padding(.vertical, 8)
        .background(.bar)
        .contentShape(.rect)
    }

    private struct CardGroup: Identifiable {
        let category: ShopCategory
        let items: [CatalogItem]
        var title: String { category.title }
        var id: String { title }
        /// Its key in the closed sections kept on this device (shared with Kitchen's).
        var foldID: String { "shop.\(title)" }
    }

    private func sections(_ items: [CatalogItem]) -> [CardGroup] {
        let bySection = Dictionary(grouping: items, by: \.section)
        return ShopCategory.allCases.compactMap { category in
            bySection[category.rawValue].map { CardGroup(category: category, items: $0) }
        }
    }

    private func visible(_ items: [CatalogItem]) -> [CatalogItem] {
        let words = query.lowercased().split(separator: " ").map(String.init)
        let filtered = items.filter { item in
            section.contains(item.section)
                && (storeFilter == nil || item.stores.contains { $0.storeId == storeFilter })
                && (words.isEmpty || words.allSatisfy { w in
                    item.item.contains(w) || item.kinds.contains { k in
                        k.item.contains(w) || k.options.contains { $0.name.lowercased().contains(w) }
                    }
                })
        }
        switch sort {
        case .name: return filtered
        case .cheapest:
            let key = { (i: CatalogItem) -> (Int, Double) in
                let b = i.stores.first?.best
                let rank = b?.unitBasis == "kg" ? 0 : b?.unitBasis == "each" ? 1 : 2
                return (rank, b.map(compareValue) ?? .infinity)
            }
            return filtered.sorted { key($0) < key($1) }
        }
    }

    // MARK: Actions

    private func load() async {
        if case .loaded = phase {} else { phase = .loading }
        do {
            let response = try await api.catalog()
            phase = .loaded(response)
            Autocomplete.learnCatalog(response.items.map(\.item)) // item names for autocomplete everywhere
        } catch {
            if !error.isCancellation { phase = .failed(error.localizedDescription) }
        }
    }

    /// The item itself goes on the list ("onion"), so the list compares every store for it.
    private func add(_ item: CatalogItem) {
        guard context.addToShoppingList(name: item.item) != nil else { return }
        added += 1
    }
}

/// The picture for an item: the product photo from the store when there is one (on white, like a shelf tag),
/// else its emoji on a soft tile, else its first letter.
struct ItemArt: View {
    let item: String
    var image: String? = nil
    var size: CGFloat = 52

    var body: some View {
        ZStack {
            RoundedRectangle(cornerRadius: size * 0.28, style: .continuous)
                .fill(image == nil ? AnyShapeStyle(Theme.saffron.opacity(0.12)) : AnyShapeStyle(.white))
            if let image, let url = URL(string: image) {
                AsyncImage(url: url, transaction: Transaction(animation: .easeIn(duration: 0.2))) { phase in
                    switch phase {
                    case .success(let picture):
                        picture.resizable().scaledToFit().padding(size * 0.08)
                    case .failure:
                        placeholder
                    default:
                        ProgressView().controlSize(.mini)
                    }
                }
            } else {
                placeholder
            }
        }
        .frame(width: size, height: size)
        .clipShape(.rect(cornerRadius: size * 0.28, style: .continuous))
        .accessibilityHidden(true)
    }

    @ViewBuilder
    private var placeholder: some View {
        if let emoji = ProduceArt.emoji(for: item) {
            Text(emoji).font(.system(size: size * 0.56))
        } else {
            Text(item.prefix(1).uppercased())
                .font(.system(size: size * 0.42, weight: .bold, design: .serif))
                .foregroundStyle(Theme.saffron)
        }
    }
}

/// One card in the grid: picture, name, the best price big and green with its store, then the other stores.
struct ItemCard: View {
    let item: CatalogItem
    let listed: Bool
    let onAdd: () -> Void

    var body: some View {
        let best = item.stores.first
        VStack(alignment: .leading, spacing: 10) {
            HStack(alignment: .top) {
                ItemArt(item: item.item, image: item.image, size: 64)
                Spacer()
                Button(action: onAdd) {
                    Image(systemName: listed ? "checkmark" : "plus")
                        .font(.subheadline.weight(.bold))
                        .foregroundStyle(listed ? .white : Theme.saffron)
                        .frame(width: 34, height: 34)
                        .background(listed ? AnyShapeStyle(Theme.herb) : AnyShapeStyle(Theme.saffron.opacity(0.15)), in: .circle)
                        .contentShape(.circle)
                }
                .buttonStyle(.plain)
                .disabled(listed)
                .accessibilityLabel(listed ? "\(item.title) is on your list" : "Add \(item.title) to List")
            }
            VStack(alignment: .leading, spacing: 2) {
                Text(item.title)
                    .font(.headline)
                    .lineLimit(1)
                Text(subtitle)
                    .font(.caption)
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
            }
            if let best {
                let parts = compareParts(best.best)
                VStack(alignment: .leading, spacing: 1) {
                    HStack(alignment: .firstTextBaseline, spacing: 1) {
                        Text(parts.value)
                            .font(.title2.weight(.bold).monospacedDigit())
                        if let unit = parts.unit {
                            Text(unit).font(.subheadline.weight(.semibold))
                        }
                        if best.best.source == "flyer" {
                            Image(systemName: "tag.fill").font(.caption).foregroundStyle(Theme.chili).padding(.leading, 4)
                                .accessibilityLabel("on sale")
                        }
                    }
                    .foregroundStyle(item.stores.count > 1 ? AnyShapeStyle(Theme.herb) : AnyShapeStyle(.primary))
                    HStack(spacing: 4) {
                        Circle().fill(StoreBadge.color(best.storeId)).frame(width: 7, height: 7)
                        Text(item.stores.count > 1 ? "at \(best.storeName) · cheapest of \(item.stores.count)" : "at \(best.storeName)")
                            .font(.caption.weight(.medium))
                            .foregroundStyle(.secondary)
                            .lineLimit(1)
                    }
                }
            }
            if item.stores.count > 1 {
                Divider()
                VStack(spacing: 5) {
                    ForEach(item.stores.dropFirst().prefix(3)) { store in
                        HStack(spacing: 6) {
                            Circle().fill(StoreBadge.color(store.storeId)).frame(width: 6, height: 6)
                            Text(store.storeName).lineLimit(1)
                            Spacer(minLength: 4)
                            Text(compareText(store.best)).monospacedDigit()
                        }
                        .font(.caption)
                        .foregroundStyle(.secondary)
                    }
                    if item.stores.count > 4 {
                        Text("+\(item.stores.count - 4) more").font(.caption2).foregroundStyle(.tertiary)
                            .frame(maxWidth: .infinity, alignment: .leading)
                    }
                }
            }
            Spacer(minLength: 0)
        }
        .padding(14)
        .frame(maxWidth: .infinity, minHeight: 210, alignment: .topLeading)
        .background(Theme.card, in: .rect(cornerRadius: 18, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 18, style: .continuous).strokeBorder(.primary.opacity(0.06)))
        .contentShape(.rect(cornerRadius: 18))
        .accessibilityElement(children: .contain)
    }

    private var subtitle: String {
        let products = item.productCount == 1 ? "1 product" : "\(item.productCount) products"
        return item.kinds.count > 1 ? "\(item.kinds.count) kinds · \(products)" : products
    }
}

/// Tapping a card: the item big, a bar chart of every store's best price, then each kind with its products.
struct CatalogItemView: View {
    let item: CatalogItem
    let api: APIClient
    @Environment(\.modelContext) private var context
    @Query(filter: #Predicate<ShoppingItem> { !$0.bought }) private var listItems: [ShoppingItem]
    @State private var added = 0

    private var onList: Set<String> { Set(listItems.map(\.key)) }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 22) {
                header
                if item.stores.count > 1 { compareCard }
                ForEach(item.kinds) { kind in
                    kindCard(kind)
                }
            }
            .padding(20)
            .frame(maxWidth: 760)
            .frame(maxWidth: .infinity)
        }
        .background(Theme.page)
        .sectionTitle(item.title)
        .sensoryFeedback(.success, trigger: added)
    }

    private var header: some View {
        let listed = onList.contains(ShoppingKey.make(item.item))
        // Picture and title side by side; the Add button beside them when there's room (Mac), under them on an iPhone.
        return ViewThatFits(in: .horizontal) {
            HStack(alignment: .center, spacing: 16) {
                headerTitle
                Spacer()
                addButton(listed)
            }
            VStack(alignment: .leading, spacing: 14) {
                headerTitle
                addButton(listed)
            }
        }
    }

    private var headerTitle: some View {
        HStack(alignment: .center, spacing: 16) {
            ItemArt(item: item.item, image: item.image, size: 88)
            VStack(alignment: .leading, spacing: 4) {
                Text(item.title)
                    .dishTitle(.largeTitle)
                    .lineLimit(2)
                    .minimumScaleFactor(0.7)
                if let best = item.stores.first {
                    Text("From \(compareText(best.best)) at \(best.storeName)")
                        .font(.subheadline)
                        .foregroundStyle(.secondary)
                }
            }
        }
    }

    private func addButton(_ listed: Bool) -> some View {
            Button {
                if context.addToShoppingList(name: item.item) != nil { added += 1 }
            } label: {
                Label(listed ? "On List" : "Add to List", systemImage: listed ? "checkmark" : "cart.badge.plus")
                    .fontWeight(.semibold)
            }
            .buttonStyle(.borderedProminent)
            .buttonBorderShape(.capsule)
            .tint(listed ? Theme.herb : Theme.saffron)
            .disabled(listed)
    }

    /// Every store's best price as a bar: shorter is cheaper; the cheapest in green.
    private var compareCard: some View {
        let values = item.stores.map { compareValue($0.best) }
        let top = values.max() ?? 1
        return VStack(alignment: .leading, spacing: 12) {
            Text("Compare Stores").font(.headline)
            ForEach(Array(item.stores.enumerated()), id: \.element.id) { index, store in
                let fraction = top > 0 ? compareValue(store.best) / top : 1
                VStack(alignment: .leading, spacing: 4) {
                    HStack {
                        Text(store.storeName).font(.subheadline.weight(index == 0 ? .semibold : .regular))
                        if store.best.source == "flyer" {
                            Text("AD").font(.caption2.weight(.bold)).foregroundStyle(.white)
                                .padding(.horizontal, 5).padding(.vertical, 1)
                                .background(Theme.chili, in: .capsule)
                        }
                        Spacer()
                        Text(compareText(store.best))
                            .font(.subheadline.weight(index == 0 ? .bold : .regular).monospacedDigit())
                            .foregroundStyle(index == 0 ? AnyShapeStyle(Theme.herb) : AnyShapeStyle(.primary))
                    }
                    GeometryReader { geo in
                        Capsule()
                            .fill(index == 0 ? AnyShapeStyle(Theme.herb) : AnyShapeStyle(StoreBadge.color(store.storeId).opacity(0.55)))
                            .frame(width: max(8, geo.size.width * fraction))
                    }
                    .frame(height: 8)
                }
                .accessibilityElement(children: .combine)
            }
        }
        .padding(16)
        .background(Theme.card, in: .rect(cornerRadius: 18, style: .continuous))
    }

    private func kindCard(_ kind: CatalogItem) -> some View {
        let listed = onList.contains(ShoppingKey.make(kind.item))
        return VStack(alignment: .leading, spacing: 0) {
            HStack {
                Text(kind.title).font(.headline)
                Text("\(kind.options.count)").font(.caption.weight(.semibold).monospacedDigit()).foregroundStyle(.secondary)
                Spacer()
                if kind.item != item.item {
                    Button {
                        if context.addToShoppingList(name: kind.item) != nil { added += 1 }
                    } label: {
                        Label(listed ? "On List" : "Add", systemImage: listed ? "checkmark" : "plus")
                            .font(.subheadline.weight(.semibold))
                    }
                    .buttonStyle(.borderless)
                    .disabled(listed)
                    .accessibilityLabel(listed ? "\(kind.title) is on your list" : "Add \(kind.title) to List")
                }
            }
            .padding(.bottom, 8)
            ForEach(Array(kind.options.enumerated()), id: \.element.id) { index, option in
                if index > 0 { Divider() }
                optionRow(option)
            }
        }
        .padding(16)
        .background(Theme.card, in: .rect(cornerRadius: 18, style: .continuous))
    }

    private func optionRow(_ m: StoreMatch) -> some View {
        let listed = onList.contains(ShoppingKey.make(m.name))
        return HStack(alignment: .center, spacing: 12) {
            ItemArt(item: m.name, image: m.imageUrl, size: 44)
                .overlay(alignment: .bottomTrailing) {
                    Circle().fill(StoreBadge.color(m.storeId)).frame(width: 10, height: 10)
                        .overlay(Circle().strokeBorder(Theme.card, lineWidth: 2))
                        .offset(x: 3, y: 3)
                }
            VStack(alignment: .leading, spacing: 2) {
                Text(m.name).font(.subheadline).fixedSize(horizontal: false, vertical: true)
                HStack(spacing: 6) {
                    Text(m.storeName).fontWeight(.medium)
                    if let size = m.sizeText, !size.isEmpty { Text(size) }
                    if m.organic == true { Text("organic").foregroundStyle(Theme.herb) }
                    if m.source == "flyer" { Text(m.note ?? m.sourceText).foregroundStyle(Theme.chili) }
                    else if m.source == "receipt" { Text(m.sourceText) }
                }
                .font(.caption)
                .foregroundStyle(.secondary)
            }
            Spacer(minLength: 8)
            VStack(alignment: .trailing, spacing: 1) {
                Text(m.priceText).font(.subheadline.weight(.semibold).monospacedDigit())
                if let was = m.regularPrice, was > m.price {
                    Text(StoreMatch.money(was)).font(.caption2.monospacedDigit()).strikethrough().foregroundStyle(.secondary)
                } else if let unit = compareParts(m).unit, compareText(m) != m.priceText {
                    Text(compareParts(m).value + unit).font(.caption2.monospacedDigit()).foregroundStyle(.secondary)
                }
            }
            Button {
                // This exact product: on the list under its own name, and the server is told it is that item.
                guard let listItem = context.addToShoppingList(name: m.name) else { return }
                added += 1
                let key = listItem.key
                Task { try? await api.matchFeedback(itemKey: key, candKey: m.candKey, verdict: "yes") }
            } label: {
                Image(systemName: listed ? "checkmark.circle.fill" : "plus.circle")
                    .font(.title3)
                    .foregroundStyle(listed ? AnyShapeStyle(Theme.herb) : AnyShapeStyle(Theme.saffron))
                    .frame(width: 40, height: 40)
                    .contentShape(.rect)
            }
            .buttonStyle(.borderless)
            .disabled(listed)
            .accessibilityLabel(listed ? "On your list" : "Add \(m.name) to List")
        }
        .padding(.vertical, 8)
        .contextMenu {
            if let link = m.url, let url = URL(string: link) {
                Link(destination: url) { Label("Open at \(m.storeName)", systemImage: "safari") }
            }
        }
    }
}

/// Lays children out left to right, wrapping to a new line when the row is full (store prices under an item).
struct FlowLayout: Layout {
    var spacing: CGFloat = 6

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let rows = arrange(width: proposal.width ?? .infinity, subviews: subviews)
        let height = rows.map(\.height).reduce(0, +) + spacing * CGFloat(max(rows.count - 1, 0))
        let width = rows.map(\.width).max() ?? 0
        return CGSize(width: proposal.width ?? width, height: height)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        var y = bounds.minY
        for row in arrange(width: bounds.width, subviews: subviews) {
            var x = bounds.minX
            for index in row.indices {
                let size = subviews[index].sizeThatFits(.unspecified)
                subviews[index].place(at: CGPoint(x: x, y: y + (row.height - size.height) / 2), proposal: ProposedViewSize(size))
                x += size.width + spacing
            }
            y += row.height + spacing
        }
    }

    private func arrange(width: CGFloat, subviews: Subviews) -> [(indices: [Int], width: CGFloat, height: CGFloat)] {
        var rows: [(indices: [Int], width: CGFloat, height: CGFloat)] = []
        var current: (indices: [Int], width: CGFloat, height: CGFloat) = ([], 0, 0)
        for (index, view) in subviews.enumerated() {
            let size = view.sizeThatFits(.unspecified)
            let needed = current.indices.isEmpty ? size.width : current.width + spacing + size.width
            if needed > width, !current.indices.isEmpty {
                rows.append(current)
                current = ([index], size.width, size.height)
            } else {
                current = (current.indices + [index], needed, max(current.height, size.height))
            }
        }
        if !current.indices.isEmpty { rows.append(current) }
        return rows
    }
}
