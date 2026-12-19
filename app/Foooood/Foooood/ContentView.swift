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
            Tab(role: .search) {
                SearchView(api: api)
            }
        }
        .environment(favorites)
        #if os(macOS)
        // Smallest Mac window that still lays out cleanly; any size above this works, including full screen.
        .frame(minWidth: 420, minHeight: 480)
        #endif
    }
}

#Preview {
    ContentView()
        .environment(PreferencesStore())
        .modelContainer(for: [KeptRecipe.self, ShoppingItem.self], inMemory: true)
}
