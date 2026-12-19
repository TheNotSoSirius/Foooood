//
//  ShoppingListView.swift
//  Foooood
//
//  Phase 3 / S1: the List tab. Type an item to add it, or add a recipe's ingredients from the recipe screen.
//  Tap the circle when an item is in the cart. Swipe for "Have it" (stays on the list, not bought) or Delete.
//  Prices and "buy what from where" come later (S2–S4).
//

import SwiftData
import SwiftUI

struct ShoppingListView: View {
    @Environment(\.modelContext) private var context
    @Query(sort: \ShoppingItem.addedAt) private var items: [ShoppingItem]
    @State private var newItem = ""
    @State private var confirmClearAll = false
    @FocusState private var addFieldFocused: Bool

    private var toBuy: [ShoppingItem] { items.filter { !$0.haveIt && !$0.bought } }
    private var atHome: [ShoppingItem] { items.filter { $0.haveIt && !$0.bought } }
    private var inCart: [ShoppingItem] { items.filter(\.bought) }

    var body: some View {
        NavigationStack {
            List {
                Section {
                    TextField("Add an item", text: $newItem)
                        .focused($addFieldFocused)
                        .submitLabel(.done)
                        .autocorrectionDisabled()
                        #if os(iOS)
                        .textInputAutocapitalization(.never)
                        #endif
                        .onSubmit(addTyped)
                } footer: {
                    if items.isEmpty {
                        Text("Or open a recipe and tap Add to List.")
                    }
                }

                if !toBuy.isEmpty {
                    Section("To buy (\(toBuy.count))") {
                        ForEach(toBuy) { item in
                            row(item)
                                .swipeActions(edge: .leading) {
                                    Button("Have It", systemImage: "house") { setHaveIt(item, true) }
                                        .tint(.teal)
                                }
                                .swipeActions(edge: .trailing) { deleteButton(item) }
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
                        Text("Have at home (\(atHome.count))")
                    } footer: {
                        Text("Not bought. Swipe right on an item to move it back to To buy.")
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
                        Text("In the cart (\(inCart.count))")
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
            .navigationTitle("Shopping List")
            .toolbar {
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

    private func row(_ item: ShoppingItem) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 12) {
            Button {
                withAnimation { item.bought.toggle() }
            } label: {
                Image(systemName: item.bought ? "checkmark.circle.fill" : "circle")
                    .foregroundStyle(item.bought ? AnyShapeStyle(.tint) : AnyShapeStyle(.tertiary))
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
            }
        }
        .accessibilityElement(children: .combine)
    }

    private func deleteButton(_ item: ShoppingItem) -> some View {
        Button("Delete", systemImage: "trash", role: .destructive) {
            withAnimation { context.delete(item) }
        }
    }

    private func setHaveIt(_ item: ShoppingItem, _ haveIt: Bool) {
        withAnimation { item.haveIt = haveIt }
        PantryMemory.set(item.key, haveIt: haveIt)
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
    let container = try! ModelContainer(for: ShoppingItem.self, configurations: ModelConfiguration(isStoredInMemoryOnly: true))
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
        .modelContainer(for: ShoppingItem.self, inMemory: true)
}
