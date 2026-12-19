//
//  ShoppingListView.swift
//  Foooood
//
//  Phase 3 / S1: the List tab. Type an item to add it, or add a recipe's ingredients from the recipe screen.
//  Tap the circle when an item is in the cart. Swipe for "Have it" (stays on the list, not bought) or Delete.
//  S2: each item to buy shows its best price; tap it for every matching product (and "Not This").
//  "Buy what from where" comes later (S4).
//

import SwiftData
import SwiftUI

struct ShoppingListView: View {
    @Environment(\.modelContext) private var context
    @Query(sort: \ShoppingItem.addedAt) private var items: [ShoppingItem]
    @State private var newItem = ""
    @State private var confirmClearAll = false
    /// Matching products per item key, from the server.
    @State private var prices: [String: ItemMatches] = [:]
    @State private var pricesError: String?
    @State private var showPlan = false
    @FocusState private var addFieldFocused: Bool

    private var toBuy: [ShoppingItem] { items.filter { !$0.haveIt && !$0.bought } }
    private var atHome: [ShoppingItem] { items.filter { $0.haveIt && !$0.bought } }
    private var inCart: [ShoppingItem] { items.filter(\.bought) }
    private var toBuyKeys: [String] { toBuy.map(\.key).sorted() }

    var body: some View {
        NavigationStack {
            List {
                Masthead(leading: Date.now.formatted(.dateTime.weekday(.wide).month(.abbreviated).day()),
                         trailing: inCart.isEmpty ? "\(toBuy.count) to buy" : "\(toBuy.count) to buy · \(inCart.count) in cart")
                    .mastheadRow()

                Section {
                    AddField(prompt: "Add an item", text: $newItem, focus: $addFieldFocused, onSubmit: addTyped)
                    if !toBuy.isEmpty {
                        Button { showPlan = true } label: {
                            Label("Where to Buy", systemImage: "map")
                                .frame(maxWidth: .infinity)
                        }
                        .buttonStyle(.borderedProminent)
                        .buttonBorderShape(.capsule)
                        .controlSize(.large)
                        .fontWeight(.semibold)
                        .listRowBackground(Color.clear)
                        .listRowInsets(EdgeInsets(top: 8, leading: 0, bottom: 0, trailing: 0))
                    }
                } footer: {
                    if items.isEmpty {
                        Text("Or open a recipe and tap Add to List.")
                    }
                }

                if !toBuy.isEmpty {
                    Section {
                        ForEach(toBuy) { item in
                            NavigationLink(value: item.key) {
                                row(item, prices: prices[item.key] ?? (prices.isEmpty ? nil : ItemMatches(key: item.key, matches: [], maybe: [])))
                            }
                                .swipeActions(edge: .leading) {
                                    Button("Have It", systemImage: "house") { setHaveIt(item, true) }
                                        .tint(.teal)
                                }
                                .swipeActions(edge: .trailing) { deleteButton(item) }
                        }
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

                if !atHome.isEmpty {
                    Section {
                        ForEach(atHome) { item in
                            row(item)
                                .swipeActions(edge: .leading) {
                                    Button("Need It", systemImage: "cart") { setHaveIt(item, false) }
                                        .tint(.orange)
                                }
                                .swipeActions(edge: .trailing) { deleteButton(item) }
                        }
                    } header: {
                        SectionHeading(title: "Have at Home", count: atHome.count, color: .teal)
                    } footer: {
                        Text("Also in At Home. Swipe right on an item to move it back to To buy.")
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
                        Text("Type an item above, or open a recipe and tap Add to List.")
                    }
                    .allowsHitTesting(false)
                    .padding(.top, 120)
                }
            }
            .themedList()
            .navigationTitle("Shopping List")
            .kitchenSwitcher()
            .navigationDestination(for: String.self) { key in
                ItemPricesView(
                    name: items.first(where: { $0.key == key })?.name ?? key,
                    matches: prices[key],
                    feedback: { candKey, verdict in await sendFeedback(itemKey: key, candKey: candKey, verdict: verdict) }
                )
            }
            .task(id: toBuyKeys) {
                // Wait a moment so typing several items asks once.
                try? await Task.sleep(for: .milliseconds(700))
                guard !Task.isCancelled else { return }
                await loadPrices()
            }
            .refreshable { await loadPrices() }
            .sheet(isPresented: $showPlan) {
                NavigationStack {
                    PlanView(items: toBuy.prefix(80).map { PlanRequestItem(key: $0.key, name: $0.name, amounts: $0.amounts) })
                }
                #if os(macOS)
                .frame(minWidth: 480, minHeight: 560)
                #endif
            }
            .toolbar {
                ToolbarItem(placement: .primaryAction) {
                    Button("Where to Buy", systemImage: "map") { showPlan = true }
                        .disabled(toBuy.isEmpty)
                        .help("The cheapest stores for everything on your list")
                }
                ToolbarItem(placement: .primaryAction) {
                    Menu("More", systemImage: "ellipsis.circle") {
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
            }
            .confirmationDialog("Clear the whole list?", isPresented: $confirmClearAll, titleVisibility: .visible) {
                Button("Clear List", role: .destructive) {
                    withAnimation { for item in items { context.delete(item) } }
                }
            } message: {
                Text("Removes all \(items.count) items. Items you marked Have It are remembered for next time.")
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

    /// "Have It" also puts the item in At Home (once; tap it there to set when it was bought).
    /// "Need It" takes back an At Home entry added today.
    private func setHaveIt(_ item: ShoppingItem, _ haveIt: Bool) {
        withAnimation { item.haveIt = haveIt }
        PantryMemory.set(item.key, haveIt: haveIt)
        if haveIt {
            if !context.hasInventory(key: item.key) {
                context.addToInventory(name: item.name, key: item.key)
                Task { await UseByReminders.requestPermissionIfNeeded() }
            }
        } else {
            context.removeInventoryBoughtToday(key: item.key)
        }
    }

    /// Checked off = bought today: it goes into the Inventory (with a use-by reminder). Unchecked = undo.
    private func toggleBought(_ item: ShoppingItem) {
        withAnimation { item.bought.toggle() }
        if item.bought {
            context.addToInventory(name: item.name, key: item.key)
            Task { await UseByReminders.requestPermissionIfNeeded() }
        } else {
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
