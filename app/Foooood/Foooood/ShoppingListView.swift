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
    @State private var prices: [String: ItemMatches] = ListPrices.byKey
    @State private var pricesError: String?
    @State private var showPlan = false
    /// Items that were already in At Home from today when they were ticked off here.
    @State private var homeBeforeTick: Set<String> = []
    /// Plain, by aisle ("shopping now"), or a card per category.
    @AppStorage("listLayout") private var layout = KitchenLayout.initial("listByAisle")
    @State private var openCategory: OpenCategory?
    @State private var showingReceipt = false
    /// Optional so previews work without it.
    private var router: AppRouter? { .shared }
    @State private var showingSpending = false
    private let api = APIClient()
    @FocusState private var addFieldFocused: Bool

    private var toBuy: [ShoppingItem] { items.filter { !$0.haveIt && !$0.bought } }
    /// Marked "Have It" before that moved items to At Home; tidied up on open.
    private var leftoverHaveIt: [ShoppingItem] { items.filter { $0.haveIt && !$0.bought } }
    private var inCart: [ShoppingItem] { items.filter(\.bought) }
    private var toBuyKeys: [String] { toBuy.map(\.key).sorted() }
    private var groups: [StoreSections.Group<ShoppingItem>] { StoreSections.shared.grouped(toBuy, key: \.key) }

    var body: some View {
        AdaptiveNavigation {
            List {

                if !toBuy.isEmpty && layout.isGrouped {
                    if let pricesError {
                        Label(pricesError, systemImage: "exclamationmark.triangle")
                            .font(.footnote)
                            .foregroundStyle(.secondary)
                    }
                    // The list in the order you walk the store.
                    if layout == .cards {
                        CategoryCardGrid(groups: groups, open: $openCategory, name: \.name)
                    } else {
                        ForEach(groups) { group in
                            CollapsibleSection(id: "list.\(group.id)", title: group.title, count: group.items.count, symbol: group.symbol) {
                                ForEach(group.items) { toBuyRow($0) }
                            }
                        }
                    }
                } else if !toBuy.isEmpty {
                    CollapsibleSection(id: "list.toBuy", title: "To Buy", count: toBuy.count) {
                        ForEach(toBuy) { toBuyRow($0) }
                    } footer: {
                        if let pricesError {
                            Label(pricesError, systemImage: "exclamationmark.triangle")
                        } else if !prices.isEmpty {
                            Text("Each store's best price, cheapest in green. Tap an item for every product and to correct matches.")
                        }
                    }
                }

                if !inCart.isEmpty {
                    CollapsibleSection(id: "list.inCart", title: "In the Cart", count: inCart.count, color: Theme.herb) {
                        ForEach(inCart) { item in
                            row(item)
                                .swipeActions(edge: .trailing) { deleteButton(item) }
                        }
                        Button("Clear Bought Items", role: .destructive) {
                            withAnimation { for item in inCart { context.delete(item) } }
                        }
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
            .frozenTop(guide: .list) {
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
                pricesPage(key)
            }
            .categoryPage($openCategory, groups: groups) { items in
                ForEach(items) { item in
                    NavigationLink { pricesPage(item.key) } label: { toBuyLabel(item) }
                        .toBuySwipes(haveIt: { haveIt(item) }, delete: { deleteButton(item) })
                }
            }
            .task { for item in leftoverHaveIt { haveIt(item) } }
            .task(id: toBuyKeys + [layout.isGrouped ? "aisle" : ""]) {
                guard layout.isGrouped else { return }
                await StoreSections.shared.load(toBuy.map { MatchRequestItem(key: $0.key, name: $0.name) })
            }
            .onChange(of: router?.addItemRequest) { addFieldFocused = true }
            .task(id: toBuyKeys) {
                // Wait a moment so typing several items asks once.
                try? await Task.sleep(for: .milliseconds(700))
                guard !Task.isCancelled else { return }
                await loadPrices()
            }
            .refreshable { await loadPrices(force: true) }
            // New Jewel/Walmart prices from Update Prices (in the Shopping tab): reload the list's prices.
            .onChange(of: PriceUpdater.shared.savedCount) { Task { await loadPrices(force: true) } }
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
                ToolbarItem(placement: .trailingActions) {
                    Button("Where to Buy", systemImage: "map") { showPlan = true }
                        .disabled(toBuy.isEmpty)
                        .help("The cheapest stores for everything on your list")
                }
                ToolbarItem(placement: .trailingActions) {
                    KitchenLayoutMenu(layout: $layout, sectionsTitle: "Shop by Aisle")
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
        NavigationLink(value: item.key) { toBuyLabel(item) }
            .toBuySwipes(haveIt: { haveIt(item) }, delete: { deleteButton(item) })
    }

    private func toBuyLabel(_ item: ShoppingItem) -> some View {
        row(item, prices: prices[item.key] ?? (prices.isEmpty ? nil : ItemMatches(key: item.key, matches: [], maybe: [])))
    }

    private func pricesPage(_ key: String) -> some View {
        ItemPricesView(
            name: items.first(where: { $0.key == key })?.name ?? key,
            matches: prices[key],
            feedback: { candKey, verdict in await sendFeedback(itemKey: key, candKey: candKey, verdict: verdict) }
        )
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
    /// While it's there, it starts unticked when a recipe's ingredients are added.
    private func haveIt(_ item: ShoppingItem) {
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
            // Already added today (typed in, or from a receipt): unchecking must leave that row alone.
            if context.inventory(key: item.key, boughtOn: .now).isEmpty { homeBeforeTick.remove(item.key) } else { homeBeforeTick.insert(item.key) }
            context.addToInventory(name: item.name, key: item.key)
            Task { await UseByReminders.requestPermissionIfNeeded() }
        } else {
            SpendLog.removeEstimate(key: item.key)
            if homeBeforeTick.remove(item.key) == nil { context.removeInventoryBoughtToday(key: item.key) }
        }
    }

    /// `force`: ask the server even if these items were just looked up (pull to refresh, new prices, Not This).
    private func loadPrices(force: Bool = false) async {
        let wanted = Array(toBuy.map { MatchRequestItem(key: $0.key, name: $0.name) }.prefix(80))
        guard !wanted.isEmpty else { return }
        if !force, ListPrices.isFresh(for: wanted.map(\.key)) {
            prices = ListPrices.byKey
            return
        }
        do {
            let response = try await APIClient().match(wanted)
            ListPrices.save(response.items, asked: wanted.map(\.key))
            prices = ListPrices.byKey
            pricesError = nil
        } catch {
            if !error.isCancellation { pricesError = "Couldn't get prices: \(error.localizedDescription)" }
        }
    }

    private func sendFeedback(itemKey: String, candKey: String, verdict: String) async {
        do {
            try await APIClient().matchFeedback(itemKey: itemKey, candKey: candKey, verdict: verdict)
            await loadPrices(force: true)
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
    }
}

private extension View {
    /// Swipe right: Have It. Swipe left: delete.
    func toBuySwipes<Delete: View>(haveIt: @escaping () -> Void, @ViewBuilder delete: () -> Delete) -> some View {
        swipeActions(edge: .leading) {
            Button("Have It", systemImage: "house", action: haveIt)
                .tint(.teal)
        }
        .swipeActions(edge: .trailing, content: delete)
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
