//
//  ShoppingListView.swift
//  Foooood
//
//  Phase 3 / S1: the List tab. Type an item to add it, or add a recipe's ingredients from the recipe screen.
//  Tap the circle when an item is in the cart. Swipe right for "Have It" (moves it to At Home) or left to Delete.
//  S2: each item to buy shows its best price; tap it for every matching product (and "Not This").
//  "Buy what from where" comes later (S4).
//

import SwiftData
import SwiftUI

struct ShoppingListView: View {
    /// False while this screen sits hidden behind another Mac section; its toolbar then stays out of the window.
    @Environment(\.sectionActive) private var sectionActive
    @Environment(\.modelContext) private var context
    @Query(sort: \ShoppingItem.addedAt) private var items: [ShoppingItem]
    @State private var newItem = ""
    @State private var confirmClearAll = false
    /// Matching products per item key, from the server.
    @State private var prices: [String: ItemMatches] = [:]
    @State private var pricesError: String?
    @State private var showPlan = false
    /// "Shopping now": group the list by store section.
    @AppStorage("listByAisle") private var byAisle = false
    @State private var showingReceipt = false
    /// Optional so previews work without it.
    private var router: AppRouter? { .shared }
    @State private var showingSpending = false
    @State private var sectionByKey: [String: StoreSection] = SectionMemory.all.compactMapValues(StoreSection.init(rawValue:))
    private let api = APIClient()
    @FocusState private var addFieldFocused: Bool

    private var toBuy: [ShoppingItem] { items.filter { !$0.haveIt && !$0.bought } }
    /// Marked "Have It" before that moved items to At Home; tidied up on open.
    private var leftoverHaveIt: [ShoppingItem] { items.filter { $0.haveIt && !$0.bought } }
    private var inCart: [ShoppingItem] { items.filter(\.bought) }
    private var toBuyKeys: [String] { toBuy.map(\.key).sorted() }

    var body: some View {
        AdaptiveNavigation {
            List {

                if !toBuy.isEmpty && byAisle {
                    // Shopping now: the list in the order you walk the store.
                    ForEach(aisles, id: \.0) { group in
                        let section = group.0
                        Section {
                            ForEach(group.1) { toBuyRow($0) }
                        } header: {
                            Label {
                                Text(section?.title ?? "Sorting…").dishTitle(.title3).foregroundStyle(.primary)
                            } icon: {
                                Image(systemName: section?.symbol ?? "hourglass").foregroundStyle(Theme.saffron)
                            }
                            .textCase(nil)
                        }
                    }
                } else if !toBuy.isEmpty {
                    Section {
                        ForEach(toBuy) { toBuyRow($0) }
                    } header: {
                        SectionHeading(title: "To Buy", count: toBuy.count)
                    } footer: {
                        if let pricesError {
                            Label(pricesError, systemImage: "exclamationmark.triangle")
                        } else if !prices.isEmpty {
                            Text("Each store's best price, cheapest in green. Tap an item for every product and to correct matches.")
                        }
                    }
                }

                if !inCart.isEmpty {
                    Section {
                        ForEach(inCart) { item in
                            row(item)
                                .swipeActions(edge: .trailing) { deleteButton(item) }
                        }
                        Button("Clear Bought Items", role: .destructive) {
                            withAnimation { for item in inCart { context.delete(item) } }
                        }
                    } header: {
                        SectionHeading(title: "In the Cart", count: inCart.count, color: Theme.herb)
                    }
                }
            }
            .overlay {
                if items.isEmpty {
                    ContentUnavailableView {
                        Label("Your list is empty", systemImage: "cart")
                    } description: {
                        Text("Type an item above, open a recipe and tap Add to List, or plan the week and Shop for the Week.")
                    }
                    .allowsHitTesting(false)
                    .padding(.top, 120)
                }
            }
            .themedList()
            // Frozen top: the counts, the add field and Where to Buy stay put while the list scrolls.
            .frozenTop {
                #if os(iOS)
                KitchenPicker()
                #endif
                    Masthead(leading: "\(toBuy.count) to buy", trailing: inCart.isEmpty ? nil : "\(inCart.count) in cart")
                    AddField(prompt: "Add an item", text: $newItem, focus: $addFieldFocused,
                             suggest: { Autocomplete.groceries($0, exclude: Set(toBuy.map(\.key))) }, onSubmit: addTyped)
                        .addFieldCard()
                    if !toBuy.isEmpty {
                        Button { showPlan = true } label: {
                            Label("Where to Buy", systemImage: "map")
                                .frame(maxWidth: .infinity)
                        }
                        .buttonStyle(.borderedProminent)
                        .buttonBorderShape(.capsule)
                        .controlSize(.large)
                        .fontWeight(.semibold)
                    }
            }
            .brandTitle("Shopping List")
            .kitchenSwitcher()
            .navigationDestination(for: String.self) { key in
                ItemPricesView(
                    name: items.first(where: { $0.key == key })?.name ?? key,
                    matches: prices[key],
                    feedback: { candKey, verdict in await sendFeedback(itemKey: key, candKey: candKey, verdict: verdict) }
                )
            }
            .task { for item in leftoverHaveIt { haveIt(item) } }
            .task(id: toBuyKeys + [byAisle ? "aisle" : ""]) { await loadSections() }
            .onChange(of: router?.addItemRequest) { addFieldFocused = true }
            .task(id: toBuyKeys) {
                // Wait a moment so typing several items asks once.
                try? await Task.sleep(for: .milliseconds(700))
                guard !Task.isCancelled else { return }
                await loadPrices()
            }
            .refreshable { await loadPrices() }
            // New Jewel/Walmart prices from Update Prices (in the Shopping tab): reload the list's prices.
            .onChange(of: PriceUpdater.shared.savedCount) { Task { await loadPrices() } }
            .sheet(isPresented: $showPlan) {
                NavigationStack {
                    PlanView(items: toBuy.prefix(80).map { PlanRequestItem(key: $0.key, name: $0.name, amounts: $0.amounts) })
                }
                #if os(macOS)
                .frame(minWidth: 480, minHeight: 560)
                #endif
            }
            .toolbar { if sectionActive {
                #if os(macOS)
                ToolbarSpacer(.flexible) // pushes the buttons to the right edge, away from the logo
                #endif
                #if os(macOS)
                // Today's date, left of the buttons (as on Tonight). Mac only: the iPhone bar has no room.
                ToolbarItem(placement: .trailingActions) { TodayLabel() }
                    .sharedBackgroundVisibility(.hidden)
                #endif
                ToolbarItem(placement: .trailingActions) {
                    Button("Where to Buy", systemImage: "map") { showPlan = true }
                        .disabled(toBuy.isEmpty)
                        .help("The cheapest stores for everything on your list")
                }
                ToolbarItem(placement: .trailingActions) {
                    Button(byAisle ? "Plain List" : "Shop by Aisle", systemImage: byAisle ? "list.bullet" : "square.grid.3x1.below.line.grid.1x2") {
                        withAnimation { byAisle.toggle() }
                    }
                    .help("Group the list by the store's sections while you shop")
                }
                ToolbarItem(placement: .trailingActions) {
                    Menu("More", systemImage: "ellipsis.circle") {
                        Button("Scan Receipt", systemImage: "receipt") { showingReceipt = true }
                        Button("Spending", systemImage: "chart.bar") { showingSpending = true }
                        Divider()
                        Button("Clear Bought Items", systemImage: "checkmark.circle") {
                            withAnimation { for item in inCart { context.delete(item) } }
                        }
                        .disabled(inCart.isEmpty)
                        Button("Clear List…", systemImage: "trash", role: .destructive) {
                            confirmClearAll = true
                        }
                        .disabled(items.isEmpty)
                    }
                }
            } }
            .sheet(isPresented: $showingReceipt) {
                ReceiptSheet(api: api)
                    #if os(macOS)
                    .frame(minWidth: 460, minHeight: 560)
                    #endif
            }
            .sheet(isPresented: $showingSpending) {
                NavigationStack { SpendingView(api: api) }
                    #if os(macOS)
                    .frame(minWidth: 460, minHeight: 560)
                    #endif
            }
            .confirmationDialog("Clear the whole list?", isPresented: $confirmClearAll, titleVisibility: .visible) {
                Button("Clear List", role: .destructive) {
                    withAnimation { for item in items { context.delete(item) } }
                }
            } message: {
                Text("Removes all \(items.count) items. Things you swiped Have It on stay remembered for next time.")
            }
        }
    }

    private func toBuyRow(_ item: ShoppingItem) -> some View {
        NavigationLink(value: item.key) {
            row(item, prices: prices[item.key] ?? (prices.isEmpty ? nil : ItemMatches(key: item.key, matches: [], maybe: [])))
        }
        .swipeActions(edge: .leading) {
            Button("Have It", systemImage: "house") { haveIt(item) }
                .tint(.teal)
        }
        .swipeActions(edge: .trailing) { deleteButton(item) }
    }

    /// To-buy items grouped by store section, in walking order; items not sorted yet come last.
    private var aisles: [(StoreSection?, [ShoppingItem])] {
        let known = sectionByKey
        let grouped = Dictionary(grouping: toBuy) { known[$0.key] }
        return (StoreSection.allCases.map { Optional($0) } + [nil]).compactMap { section in
            grouped[section].map { (section, $0) }
        }
    }

    /// Ask the server for the sections of items not sorted yet (it decides each item once, for good).
    private func loadSections() async {
        sectionByKey.merge(SectionMemory.all.compactMapValues(StoreSection.init(rawValue:))) { _, new in new }
        let unknown = toBuy.filter { sectionByKey[$0.key] == nil }
        guard byAisle, !unknown.isEmpty else { return }
        let request = unknown.prefix(60).map { MatchRequestItem(key: $0.key, name: $0.name) }
        let response = try? await api.shelfLife(Array(request))
        let found = Dictionary((response?.items ?? []).compactMap { i in i.section.map { (i.key, $0) } }, uniquingKeysWith: { a, _ in a })
        SectionMemory.save(found)
        withAnimation {
            sectionByKey.merge(found.compactMapValues(StoreSection.init(rawValue:))) { _, new in new }
            // Anything the server couldn't place yet (daily limit, offline): a guess from its name for now, not
            // saved, so it never sits under "Sorting…"; the server is asked again next time (2026-12-22).
            for item in unknown where sectionByKey[item.key] == nil {
                sectionByKey[item.key] = StoreSection.guess(item.name)
            }
        }
    }

    private func row(_ item: ShoppingItem, prices matches: ItemMatches? = nil) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 12) {
            Button {
                toggleBought(item)
            } label: {
                Image(systemName: item.bought ? "checkmark.circle.fill" : "circle")
                    .font(.title3)
                    .foregroundStyle(item.bought ? AnyShapeStyle(Theme.herb) : AnyShapeStyle(.tertiary))
                    .contentTransition(.symbolEffect(.replace))
                    .frame(minWidth: 28, minHeight: 28)
                    .contentShape(.rect)
            }
            .buttonStyle(.plain)
            .disabled(item.haveIt)
            .opacity(item.haveIt ? 0 : 1)
            .accessibilityLabel(item.bought ? "In the cart" : "Not in the cart")
            .accessibilityHint("Marks \(item.name) as in the cart")
            .sensoryFeedback(.selection, trigger: item.bought)

            VStack(alignment: .leading, spacing: 2) {
                HStack(alignment: .firstTextBaseline) {
                    FoodIconView(name: item.name)
                    Text(item.name.capitalized(with: .current))
                        .strikethrough(item.bought)
                        .foregroundStyle(item.bought || item.haveIt ? .secondary : .primary)
                    Spacer(minLength: 8)
                    if let amount = item.amountText {
                        Text(amount)
                            .font(.subheadline.monospacedDigit())
                            .foregroundStyle(.secondary)
                    }
                }
                if !item.recipes.isEmpty {
                    Text("for \(item.recipes.formatted(.list(type: .and)))")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                        .lineLimit(2)
                }
                if !item.haveIt && !item.bought {
                    BestPriceLine(matches: matches)
                }
            }
        }
        .accessibilityElement(children: .combine)
    }

    private func deleteButton(_ item: ShoppingItem) -> some View {
        Button("Delete", systemImage: "trash", role: .destructive) {
            withAnimation { context.delete(item) }
        }
    }

    /// "Have It": off the list and into At Home (once; tap it there to set when it was bought).
    /// Remembered, so it starts unticked next time a recipe's ingredients are added.
    private func haveIt(_ item: ShoppingItem) {
        PantryMemory.set(item.key, haveIt: true)
        if !context.hasInventory(key: item.key) {
            context.addToInventory(name: item.name, key: item.key)
            Task { await UseByReminders.requestPermissionIfNeeded() }
        }
        withAnimation { context.delete(item) }
    }

    /// Checked off = bought today: it goes into the Inventory (with a use-by reminder). Unchecked = undo.
    private func toggleBought(_ item: ShoppingItem) {
        withAnimation { item.bought.toggle() }
        if item.bought {
            SpendLog.recordEstimate(key: item.key, name: item.name, matches: prices[item.key])
            context.addToInventory(name: item.name, key: item.key)
            Task { await UseByReminders.requestPermissionIfNeeded() }
        } else {
            SpendLog.removeEstimate(key: item.key)
            context.removeInventoryBoughtToday(key: item.key)
        }
    }

    private func loadPrices() async {
        let wanted = toBuy.map { MatchRequestItem(key: $0.key, name: $0.name) }
        guard !wanted.isEmpty else { return }
        do {
            let response = try await APIClient().match(Array(wanted.prefix(80)))
            prices = Dictionary(response.items.map { ($0.key, $0) }, uniquingKeysWith: { a, _ in a })
            pricesError = nil
        } catch {
            if !error.isCancellation { pricesError = "Couldn't get prices: \(error.localizedDescription)" }
        }
    }

    private func sendFeedback(itemKey: String, candKey: String, verdict: String) async {
        do {
            try await APIClient().matchFeedback(itemKey: itemKey, candKey: candKey, verdict: verdict)
            await loadPrices()
        } catch {
            if !error.isCancellation { pricesError = "Couldn't save that: \(error.localizedDescription)" }
        }
    }

    private func addTyped() {
        let text = newItem.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else { return }
        // A typed item is wanted now, even if it's usually at home.
        withAnimation {
            let item = context.addToShoppingList(name: text, haveIt: false)
            item?.haveIt = false
        }
        newItem = ""
        addFieldFocused = true
    }
}

#Preview("With items") {
    let container = try! ModelContainer(for: ShoppingItem.self, InventoryItem.self, configurations: ModelConfiguration(isStoredInMemoryOnly: true))
    let context = container.mainContext
    context.addToShoppingList(name: "potato", quantity: 500, unit: "g", recipe: "Dum Aloo")
    context.addToShoppingList(name: "potato", quantity: 1, unit: "kg", recipe: "Aloo Gobi")
    context.addToShoppingList(name: "green chili", quantity: 3, unit: nil, recipe: "Dum Aloo")
    context.addToShoppingList(name: "salt", quantity: 1, unit: "tsp", recipe: "Dum Aloo", haveIt: true)
    context.addToShoppingList(name: "cilantro")
    return ShoppingListView().modelContainer(container)
}

#Preview("Empty") {
    ShoppingListView()
        .modelContainer(for: [ShoppingItem.self, InventoryItem.self], inMemory: true)
}
