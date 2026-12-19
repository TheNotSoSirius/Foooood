//
//  ContentView.swift
//  Foooood
//

import SwiftData
import SwiftUI

struct ContentView: View {
    private let api = APIClient()
    @State private var favorites = FavoritesStore()
    @Query(filter: #Predicate<ShoppingItem> { !$0.haveIt && !$0.bought }) private var toBuy: [ShoppingItem]
    @Query private var inventory: [InventoryItem]

    /// Items still waiting for a "good for N days" suggestion from the server.
    private var unknownShelfLife: [String] { Array(Set(inventory.filter { $0.useWithinDays == nil }.map(\.key))).sorted() }
    /// Changes whenever a reminder would change.
    private var reminderSignature: String {
        inventory.map { "\($0.name)|\(Int($0.useBy.timeIntervalSince1970))" }.sorted().joined(separator: ",")
    }

    var body: some View {
        TabView {
            Tab("Tonight", systemImage: "fork.knife") {
                TonightView(api: api)
            }
            Tab("Saved", systemImage: "bookmark") {
                SavedView(api: api)
            }
            Tab("List", systemImage: "cart") {
                ShoppingListView()
            }
            .badge(toBuy.count)
            Tab("Inventory", systemImage: "refrigerator") {
                InventoryView()
            }
            .badge(inventory.filter(\.useSoon).count)
            Tab(role: .search) {
                SearchView(api: api)
            }
        }
        .environment(favorites)
        .fontDesign(.rounded)
        .task(id: unknownShelfLife) { await fillShelfLife(unknownShelfLife) }
        .task(id: reminderSignature) {
            await UseByReminders.reschedule(inventory.map { UseByReminders.Due(name: $0.name, useBy: $0.useBy) })
        }
        #if os(macOS)
        // Smallest Mac window that still lays out cleanly; any size above this works, including full screen.
        .frame(minWidth: 420, minHeight: 480)
        #endif
    }
}

extension ContentView {
    /// Ask the server how long new items stay good (it remembers; Claude suggests once per item).
    fileprivate func fillShelfLife(_ keys: [String]) async {
        guard !keys.isEmpty else { return }
        let items = keys.map { key in MatchRequestItem(key: key, name: inventory.first { $0.key == key }?.name ?? key) }
        guard let response = try? await api.shelfLife(items) else { return } // try again next launch
        let byKey = Dictionary(response.items.map { ($0.key, $0) }, uniquingKeysWith: { a, _ in a })
        for item in inventory where item.useWithinDays == nil {
            guard let info = byKey[item.key] else { continue }
            item.useWithinDays = ShelfLifeMemory.days(for: item.key) ?? info.days
            item.storage = info.storage
            item.tip = info.tip
        }
    }
}

#Preview {
    ContentView()
        .environment(PreferencesStore())
        .modelContainer(for: [KeptRecipe.self, ShoppingItem.self, InventoryItem.self], inMemory: true)
}
