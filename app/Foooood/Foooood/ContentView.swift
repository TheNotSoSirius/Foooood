//
//  ContentView.swift
//  Foooood
//

import SwiftUI

struct ContentView: View {
    private let api = APIClient()

    var body: some View {
        TabView {
            Tab("Tonight", systemImage: "fork.knife") {
                TonightView(api: api)
            }
            Tab(role: .search) {
                SearchView(api: api)
            }
        }
    }
}

#Preview {
    ContentView()
}
