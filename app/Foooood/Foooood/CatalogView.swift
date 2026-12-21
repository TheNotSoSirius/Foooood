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
    var id: String { item }

    var kinds: [CatalogItem] { varieties ?? [self] }
    var productCount: Int { varieties?.reduce(0) { $0 + $1.options.count } ?? options.count }

    /// "Yellow onion"
    var title: String { item.prefix(1).uppercased() + item.dropFirst() }
}

enum CatalogSection: String, CaseIterable, Identifiable {
    case produce = "Produce", vegetables = "Vegetables", fruits = "Fruits", herbs = "Herbs", all = "Everything"
    var id: String { rawValue }

    func contains(_ section: String) -> Bool {
        switch self {
        case .produce: return ["vegetables", "fruits", "herbs", "produce"].contains(section)
        case .vegetables: return section == "vegetables"
        case .fruits: return section == "fruits"
        case .herbs: return section == "herbs"
        case .all: return true
        }
    }
}

enum CatalogSort: String, CaseIterable, Identifiable {
    case name = "Name", cheapest = "Cheapest per lb"
    var id: String { rawValue }
}

/// What one option costs in comparable terms: "$0.89/lb", "$0.75 ea", else its price ("3 for $1").
func compareText(_ m: StoreMatch) -> String {
    if let unit = m.unitPrice, let basis = m.unitBasis {
        switch basis {
        case "kg": return "\(StoreMatch.money(unit * 0.453592))/lb"
        case "l": return "\(StoreMatch.money(unit))/l"
        case "each": return "\(StoreMatch.money(unit)) ea"
        default: break
        }
    }
    return m.priceText
}

struct CatalogView: View {
    let api: APIClient
    @Environment(\.sectionActive) private var sectionActive
    @Environment(\.modelContext) private var context
    @Query(filter: #Predicate<ShoppingItem> { !$0.bought }) private var listItems: [ShoppingItem]
    @State private var phase: LoadPhase<CatalogResponse> = .idle
    @State private var query = ""
    @AppStorage("catalogSection") private var section: CatalogSection = .produce
    @AppStorage("catalogSort") private var sort: CatalogSort = .name
    @State private var storeFilter: String?
    @State private var added = 0

    private var onList: Set<String> { Set(listItems.map(\.key)) }

    var body: some View {
        AdaptiveNavigation {
            content
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .sectionTitle("Shopping")
                #if os(macOS)
                .safeAreaInset(edge: .top, spacing: 0) { filterBar.padding(.top, 8) }
                #else
                .searchable(text: $query, prompt: "Okra, mango, basmati…")
                .safeAreaInset(edge: .top, spacing: 0) { filterBar }
                #endif
                .toolbar { if sectionActive {
                    ToolbarItem(placement: .primaryAction) {
                        Menu("Sort", systemImage: "arrow.up.arrow.down") {
                            Picker("Sort", selection: $sort) {
                                ForEach(CatalogSort.allCases) { Text($0.rawValue).tag($0) }
                            }
                        }
                        .help("Sort by name or by the cheapest price per pound")
                    }
                    ToolbarItem(placement: .primaryAction) {
                        UpdatePricesButton()
                    }
                } }
                .navigationDestination(for: CatalogItem.self) { item in
                    CatalogItemView(item: item, api: api)
                }
                .refreshable { await load() }
                .sensoryFeedback(.success, trigger: added)
        }
        .task { if case .idle = phase { await load() } }
        // New Jewel/Walmart prices came in from Update Prices: show them.
        .onChange(of: PriceUpdater.shared.savedCount) { Task { await load() } }
    }

    // MARK: Filters

    private var filterBar: some View {
        VStack(alignment: .leading, spacing: 8) {
            #if os(macOS)
            HStack(spacing: 8) {
                Image(systemName: "magnifyingglass").foregroundStyle(.secondary)
                TextField("Okra, mango, basmati…", text: $query).textFieldStyle(.plain)
                if !query.isEmpty {
                    Button("Clear", systemImage: "xmark.circle.fill") { query = "" }
                        .labelStyle(.iconOnly).buttonStyle(.plain).foregroundStyle(.secondary)
                }
            }
            .padding(.horizontal, 12).padding(.vertical, 8)
            .glassEffect(.regular, in: .capsule)
            #endif
            Picker("Section", selection: $section) {
                ForEach(CatalogSection.allCases) { Text($0.rawValue).tag($0) }
            }
            .pickerStyle(.segmented)
            .labelsHidden()
            if case .loaded(let response) = phase, response.stores.count > 1 {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 6) {
                        storeChip(id: nil, name: "All stores")
                        ForEach(response.stores) { storeChip(id: $0.storeId, name: $0.name) }
                    }
                }
            }
        }
        .padding(.horizontal, 16)
        .padding(.bottom, 8)
        .background(.bar)
    }

    private func storeChip(id: String?, name: String) -> some View {
        let selected = storeFilter == id
        let color = id.map(StoreBadge.color) ?? Theme.saffron
        return Button {
            withAnimation { storeFilter = selected && id != nil ? nil : id }
        } label: {
            Text(name)
                .font(.caption.weight(.semibold))
                .padding(.horizontal, 10).padding(.vertical, 5)
                .foregroundStyle(selected ? .white : color)
                .background(selected ? AnyShapeStyle(color) : AnyShapeStyle(color.opacity(0.14)), in: .capsule)
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(selected ? .isSelected : [])
    }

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
                                       description: Text("Prices appear after the collector's daily run, or tap Update Prices for Jewel and Walmart produce."))
            } else if shown.isEmpty {
                ContentUnavailableView.search(text: query.isEmpty ? section.rawValue : query)
            } else {
                List {
                    Masthead(leading: "\(shown.count) \(shown.count == 1 ? "item" : "items")",
                             trailing: storeFilter.flatMap { id in response.stores.first { $0.storeId == id }?.name } ?? "\(response.stores.count) stores")
                        .mastheadRow()
                    ForEach(shown) { item in
                        NavigationLink(value: item) { row(item) }
                            .swipeActions(edge: .leading) {
                                if !onList.contains(ShoppingKey.make(item.item)) {
                                    Button("Add to List", systemImage: "cart.badge.plus") { add(item) }
                                        .tint(Theme.herb)
                                }
                            }
                            .contextMenu {
                                Button("Add to List", systemImage: "cart.badge.plus") { add(item) }
                                    .disabled(onList.contains(ShoppingKey.make(item.item)))
                            }
                    }
                }
                .themedList()
            }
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
            // Per kg first (produce by weight), then per each, then the rest; cheapest store's cost within each.
            let key = { (i: CatalogItem) -> (Int, Double) in
                let b = i.stores.first?.best
                let rank = b?.unitBasis == "kg" ? 0 : b?.unitBasis == "each" ? 1 : 2
                return (rank, b?.unitPrice ?? b?.price ?? .infinity)
            }
            return filtered.sorted { key($0) < key($1) }
        }
    }

    private func row(_ item: CatalogItem) -> some View {
        let listed = onList.contains(ShoppingKey.make(item.item))
        let icon = FoodIcon.of(item.item)
        return HStack(alignment: .top, spacing: 12) {
            Image(systemName: icon.symbol)
                .foregroundStyle(icon.color)
                .frame(width: 22)
                .padding(.top, 2)
            VStack(alignment: .leading, spacing: 6) {
                HStack(alignment: .firstTextBaseline) {
                    Text(item.title).font(.body.weight(.semibold))
                    let products = item.productCount == 1 ? "1 product" : "\(item.productCount) products"
                    Text(item.kinds.count > 1 ? "\(item.kinds.count) kinds · \(products)" : products)
                        .font(.caption2).foregroundStyle(.secondary)
                }
                FlowLayout(spacing: 6) {
                    ForEach(Array(item.stores.enumerated()), id: \.element.id) { index, store in
                        storePrice(store, cheapest: index == 0 && item.stores.count > 1)
                    }
                }
            }
            Spacer(minLength: 4)
            Button {
                add(item)
            } label: {
                Image(systemName: listed ? "checkmark.circle.fill" : "plus.circle")
                    .font(.title3)
                    .foregroundStyle(listed ? AnyShapeStyle(Theme.herb) : AnyShapeStyle(.tint))
                    .frame(width: 44, height: 44)
                    .contentShape(.rect)
            }
            .buttonStyle(.borderless)
            .disabled(listed)
            .accessibilityLabel(listed ? "\(item.title) is on your list" : "Add \(item.title) to List")
        }
    }

    /// "Aldi $0.89/lb" — the cheapest store's price in green.
    private func storePrice(_ store: CatalogItem.StoreBest, cheapest: Bool) -> some View {
        HStack(spacing: 4) {
            StoreBadge(storeId: store.storeId, name: store.storeName)
            Text(compareText(store.best))
                .font(.caption.weight(cheapest ? .bold : .regular).monospacedDigit())
                .foregroundStyle(cheapest ? AnyShapeStyle(Theme.herb) : AnyShapeStyle(.secondary))
            if store.best.source == "flyer" {
                Image(systemName: "tag.fill").font(.caption2).foregroundStyle(Theme.chili)
                    .accessibilityLabel("on sale")
            }
        }
    }

    // MARK: Actions

    private func load() async {
        if case .loaded = phase {} else { phase = .loading }
        do {
            phase = .loaded(try await api.catalog())
        } catch {
            if !error.isCancellation { phase = .failed(error.localizedDescription) }
        }
    }

    /// The item itself goes on the list ("yellow onion"), so the list compares every store for it.
    private func add(_ item: CatalogItem) {
        guard context.addToShoppingList(name: item.item) != nil else { return }
        added += 1
    }
}

/// Tapping a row: its kinds ("yellow onion", "red onion"), each with every store's price and every product.
struct CatalogItemView: View {
    let item: CatalogItem
    let api: APIClient
    @Environment(\.modelContext) private var context
    @Query(filter: #Predicate<ShoppingItem> { !$0.bought }) private var listItems: [ShoppingItem]
    @State private var added = 0

    private var onList: Set<String> { Set(listItems.map(\.key)) }

    var body: some View {
        List {
            Section {
                let listed = onList.contains(ShoppingKey.make(item.item))
                Button {
                    if context.addToShoppingList(name: item.item) != nil { added += 1 }
                } label: {
                    Label(listed ? "\(item.title) is on your list" : "Add \(item.title) to List",
                          systemImage: listed ? "checkmark.circle.fill" : "cart.badge.plus")
                        .frame(maxWidth: .infinity)
                }
                .buttonStyle(.borderedProminent)
                .buttonBorderShape(.capsule)
                .controlSize(.large)
                .disabled(listed)
                .listRowBackground(Color.clear)
            } footer: {
                Text("Any kind will do: your list shows every store's best price for \(item.item). Or pick a kind or a product below.")
            }
            ForEach(item.kinds) { kind in
                Section {
                    ForEach(kind.options) { option in
                        optionRow(option)
                    }
                } header: {
                    kindHeader(kind)
                }
            }
        }
        .themedList()
        .sectionTitle(item.title)
        .sensoryFeedback(.success, trigger: added)
    }

    /// "Yellow onion  [+]" over "Woodman's $0.80/lb · Aldi $0.83/lb …"
    private func kindHeader(_ kind: CatalogItem) -> some View {
        let listed = onList.contains(ShoppingKey.make(kind.item))
        return VStack(alignment: .leading, spacing: 6) {
            HStack {
                Text(kind.title)
                    .font(.headline)
                    .foregroundStyle(.primary)
                    .textCase(nil)
                Spacer()
                if kind.item != item.item {
                    Button {
                        if context.addToShoppingList(name: kind.item) != nil { added += 1 }
                    } label: {
                        Label(listed ? "On List" : "Add", systemImage: listed ? "checkmark.circle.fill" : "plus.circle")
                            .font(.subheadline.weight(.semibold))
                    }
                    .buttonStyle(.borderless)
                    .disabled(listed)
                    .textCase(nil)
                    .accessibilityLabel(listed ? "\(kind.title) is on your list" : "Add \(kind.title) to List")
                }
            }
            FlowLayout(spacing: 6) {
                ForEach(Array(kind.stores.enumerated()), id: \.element.id) { index, store in
                    HStack(spacing: 4) {
                        StoreBadge(storeId: store.storeId, name: store.storeName)
                        Text(compareText(store.best))
                            .font(.caption.weight(index == 0 && kind.stores.count > 1 ? .bold : .regular).monospacedDigit())
                            .foregroundStyle(index == 0 && kind.stores.count > 1 ? AnyShapeStyle(Theme.herb) : AnyShapeStyle(.secondary))
                    }
                }
            }
            .textCase(nil)
        }
        .padding(.top, 6)
    }

    private func optionRow(_ m: StoreMatch) -> some View {
        let listed = onList.contains(ShoppingKey.make(m.name))
        return HStack(alignment: .top, spacing: 12) {
            VStack(alignment: .leading, spacing: 3) {
                HStack(spacing: 6) {
                    StoreBadge(storeId: m.storeId, name: m.storeName)
                    if m.organic == true { Text("organic").font(.caption2.weight(.semibold)).foregroundStyle(Theme.herb) }
                }
                Text(m.name).fixedSize(horizontal: false, vertical: true)
                HStack(spacing: 6) {
                    if let size = m.sizeText, !size.isEmpty { Text(size) }
                    Text(compareText(m))
                }
                .font(.caption)
                .foregroundStyle(.secondary)
                if m.source != "shelf" || m.note != nil {
                    Text([m.source == "shelf" ? nil : m.sourceText, m.note].compactMap { $0 }.joined(separator: " · "))
                        .font(.caption2)
                        .foregroundStyle(m.source == "flyer" ? AnyShapeStyle(Theme.chili) : AnyShapeStyle(.secondary))
                }
            }
            Spacer(minLength: 8)
            VStack(alignment: .trailing, spacing: 2) {
                Text(m.priceText).font(.body.weight(.semibold).monospacedDigit())
                if let was = m.regularPrice, was > m.price {
                    Text(StoreMatch.money(was)).font(.caption.monospacedDigit()).strikethrough().foregroundStyle(.secondary)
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
                    .foregroundStyle(listed ? AnyShapeStyle(Theme.herb) : AnyShapeStyle(.tint))
                    .frame(width: 44, height: 44)
                    .contentShape(.rect)
            }
            .buttonStyle(.borderless)
            .disabled(listed)
            .accessibilityLabel(listed ? "On your list" : "Add \(m.name) to List")
        }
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
