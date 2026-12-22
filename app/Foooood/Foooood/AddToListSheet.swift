//
//  AddToListSheet.swift
//  Foooood
//
//  Phase 3 / S1: pick which of a recipe's ingredients go on the shopping list. Optional ingredients and ones the
//  owner usually has at home (PantryMemory) start unticked; everything else starts ticked.
//

import SwiftData
import SwiftUI

struct AddToListSheet: View {
    let recipeTitle: String
    let ingredients: [Recipe.Ingredient]
    /// Called with how many items were added.
    var onAdded: (Int) -> Void = { _ in }

    @Environment(\.modelContext) private var context
    @Environment(\.dismiss) private var dismiss
    @State private var picked: Set<Int>

    init(recipeTitle: String, ingredients: [Recipe.Ingredient], onAdded: @escaping (Int) -> Void = { _ in }) {
        self.recipeTitle = recipeTitle
        self.ingredients = ingredients
        self.onAdded = onAdded
        let pantry = PantryMemory.keys
        _picked = State(initialValue: Set(ingredients.indices.filter { i in
            !ingredients[i].optional && !pantry.contains(ShoppingKey.make(ingredients[i].name))
        }))
    }

    var body: some View {
        NavigationStack {
            List {
                Section {
                    ForEach(Array(ingredients.enumerated()), id: \.offset) { index, ingredient in
                        let on = picked.contains(index)
                        Button {
                            if on { picked.remove(index) } else { picked.insert(index) }
                        } label: {
                            HStack(alignment: .firstTextBaseline, spacing: 12) {
                                Image(systemName: on ? "checkmark.circle.fill" : "circle")
                                    .foregroundStyle(on ? AnyShapeStyle(.tint) : AnyShapeStyle(.tertiary))
                                    .contentTransition(.symbolEffect(.replace))
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(ingredient.text)
                                        .foregroundStyle(.primary)
                                    if let note = note(for: ingredient) {
                                        Text(note)
                                            .font(.caption)
                                            .foregroundStyle(.secondary)
                                    }
                                }
                            }
                            .contentShape(.rect)
                        }
                        .buttonStyle(.plain)
                        .accessibilityAddTraits(on ? .isSelected : [])
                    }
                } footer: {
                    Text("Items already on your list are combined, with amounts added up where the units match.")
                }
            }
            .navigationTitle("Add to List")
            #if os(iOS)
            .navigationBarTitleDisplayMode(.inline)
            #endif
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { dismiss() }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button(picked.isEmpty ? "Add" : "Add \(picked.count)") { add() }
                        .disabled(picked.isEmpty)
                }
                ToolbarItemGroup(placement: .automatic) {
                    Button("Select All") { picked = Set(ingredients.indices) }
                        .disabled(picked.count == ingredients.count)
                    Button("Deselect All") { picked = [] }
                        .disabled(picked.isEmpty)
                }
            }
        }
        #if os(macOS)
        .frame(minWidth: 380, minHeight: 460)
        #endif
    }

    private func note(for ingredient: Recipe.Ingredient) -> String? {
        if PantryMemory.contains(ShoppingKey.make(ingredient.name)) { return "Usually at home" }
        if ingredient.optional { return "Optional" }
        return nil
    }

    private func add() {
        for index in picked.sorted() {
            let ingredient = ingredients[index]
            let item = context.addToShoppingList(name: ingredient.name, quantity: ingredient.quantity,
                                                 unit: ingredient.unit, recipe: recipeTitle)
            // Ticked on purpose: needed this time, even if it's usually at home.
            item?.haveIt = false
        }
        onAdded(picked.count)
        dismiss()
    }
}

#Preview {
    AddToListSheet(recipeTitle: FeedVideo.sampleRecipe.title, ingredients: FeedVideo.sampleRecipe.ingredients)
        .modelContainer(for: ShoppingItem.self, inMemory: true)
}
