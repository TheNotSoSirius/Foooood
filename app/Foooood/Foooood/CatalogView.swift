//
//  CatalogView.swift
//  Foooood
//
//  The Shopping tab (2026-12-20): browse everything the stores sell that we have a current price for — every fruit,
//  vegetable and herb at Aldi and Woodman's (read daily), Jewel and Walmart produce (Update Prices), the watch-list
//  products, receipts, and this week's flyer deals — and add any of it to the shopping list. Adding a product also
//  tells the server "this product is that item", so the list shows its price from then on.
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
    let items: [StoreMatch]
    let stores: [Store]
}

enum CatalogSection: String, CaseIterable, Identifiable {
    case produce = "Produce", vegetables = "Vegetables", fruits = "Fruits", herbs = "Herbs", all = "Everything"
    var id: String { rawValue }

    func contains(_ item: StoreMatch) -> Bool {
        let s = item.section ?? "other"
        switch self {
        case .produce: return ["vegetables", "fruits", "herbs", "produce"].contains(s)
        case .vegetables: return s == "vegetables"
        case .fruits: return s == "fruits"
        case .herbs: return s == "herbs"
        case .all: return true
        }
    }
}

enum CatalogSort: String, CaseIterable, Identifiable {
    case name = "Name", unitPrice = "Cheapest per lb", price = "Lowest price"
    var id: String { rawValue }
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
                        .help("Sort by name or price")
                    }
                    ToolbarItem(placement: .primaryAction) {
                        UpdatePricesButton()
                    }
                } }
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
                    Masthead(leading: "\(shown.count) \(shown.count == 1 ? "product" : "products")",
                             trailing: storeFilter.flatMap { id in response.stores.first { $0.storeId == id }?.name } ?? "\(response.stores.count) stores")
                        .mastheadRow()
                    ForEach(shown) { item in
                        row(item)
                    }
                }
                .themedList()
            }
        }
    }

    private func visible(_ items: [StoreMatch]) -> [StoreMatch] {
        let q = query.trimmingCharacters(in: .whitespaces).lowercased()
        let words = q.split(separator: " ").map(String.init)
        let filtered = items.filter { item in
            section.contains(item)
                && (storeFilter == nil || item.storeId == storeFilter)
                && (words.isEmpty || words.allSatisfy { item.name.lowercased().contains($0) })
        }
        switch sort {
        case .name: return filtered
        case .price: return filtered.sorted { $0.price / max($0.quantity, 1) < $1.price / max($1.quantity, 1) }
        case .unitPrice:
            // Per kg first (produce by weight), then per each, then items without a unit price.
            let rank = { (m: StoreMatch) -> Int in m.unitBasis == "kg" || m.unitBasis == "l" ? 0 : m.unitBasis == "each" ? 1 : 2 }
            return filtered.sorted { (rank($0), $0.unitPrice ?? .infinity) < (rank($1), $1.unitPrice ?? .infinity) }
        }
    }

    private func row(_ item: StoreMatch) -> some View {
        let key = ShoppingKey.make(item.name)
        let listed = onList.contains(key)
        return HStack(alignment: .top, spacing: 12) {
            VStack(alignment: .leading, spacing: 4) {
                Text(item.name)
                    .font(.body.weight(.medium))
                    .fixedSize(horizontal: false, vertical: true)
                HStack(spacing: 6) {
                    StoreBadge(storeId: item.storeId, name: item.storeName)
                    if let size = item.sizeText, !size.isEmpty { Text(size) }
                    if let unit = unitLine(item) { Text(unit) }
                }
                .font(.caption)
                .foregroundStyle(.secondary)
                if item.source != "shelf" || item.note != nil {
                    Text([item.source == "shelf" ? nil : item.sourceText, item.note].compactMap { $0 }.joined(separator: " · "))
                        .font(.caption2)
                        .foregroundStyle(item.source == "flyer" ? AnyShapeStyle(Theme.chili) : AnyShapeStyle(.secondary))
                }
            }
            Spacer(minLength: 8)
            VStack(alignment: .trailing, spacing: 2) {
                Text(item.priceText)
                    .font(.body.weight(.semibold).monospacedDigit())
                if let was = item.regularPrice, was > item.price {
                    Text(StoreMatch.money(was))
                        .font(.caption.monospacedDigit())
                        .strikethrough()
                        .foregroundStyle(.secondary)
                }
            }
            Button {
                add(item)
            } label: {
                Image(systemName: listed ? "checkmark.circle.fill" : "plus.circle")
                    .font(.title3)
                    .foregroundStyle(listed ? AnyShapeStyle(Theme.herb) : AnyShapeStyle(.tint))
                    .frame(width: 44, height: 44)
                    .contentShape(.rect)
            }
            .buttonStyle(.plain)
            .disabled(listed)
            .accessibilityLabel(listed ? "On your list" : "Add \(item.name) to List")
        }
        .swipeActions(edge: .leading) {
            if !listed {
                Button("Add to List", systemImage: "cart.badge.plus") { add(item) }
                    .tint(Theme.herb)
            }
        }
        .contextMenu {
            Button("Add to List", systemImage: "cart.badge.plus") { add(item) }.disabled(listed)
            if let link = item.url, let url = URL(string: link) {
                Link(destination: url) { Label("Open at \(item.storeName)", systemImage: "safari") }
            }
        }
    }

    /// "$2.20/lb" for produce by weight (the stores price per pound), "$0.33 each" for multi-buys.
    private func unitLine(_ item: StoreMatch) -> String? {
        guard let unitPrice = item.unitPrice, let basis = item.unitBasis else { return nil }
        switch basis {
        case "kg": return "\(StoreMatch.money(unitPrice * 0.453592))/lb"
        case "l": return "\(StoreMatch.money(unitPrice))/l"
        case "each": return item.quantity != 1 || (item.sizeText ?? "").contains("ct") ? "\(StoreMatch.money(unitPrice)) each" : nil
        default: return nil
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

    /// Adds the product to the list under its own name, and tells the server it is that item, so the list shows this
    /// product's price (and still compares the other stores' matches).
    private func add(_ item: StoreMatch) {
        guard let listItem = context.addToShoppingList(name: item.name) else { return }
        added += 1
        let key = listItem.key
        Task { try? await api.matchFeedback(itemKey: key, candKey: item.candKey, verdict: "yes") }
    }
}
