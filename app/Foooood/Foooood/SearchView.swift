//
//  SearchView.swift
//  Foooood
//
//  Search YouTube for a dish or ingredient. Searches run when the person presses Search, not while
//  typing, because each new search uses one of the day's YouTube searches.
//

import SwiftUI

struct SearchView: View {
    let api: APIClient
    @State private var query: String
    @State private var phase: LoadPhase<SearchResponse>

    init(api: APIClient, query: String = "", initialPhase: LoadPhase<SearchResponse> = .idle) {
        self.api = api
        _query = State(initialValue: query)
        _phase = State(initialValue: initialPhase)
    }

    var body: some View {
        NavigationStack {
            content
                .navigationTitle("Search")
                .searchable(text: $query, prompt: "Dish or ingredient, like paneer")
                .onSubmit(of: .search) { Task { await run() } }
                .onChange(of: query) { _, new in
                    if new.trimmingCharacters(in: .whitespaces).isEmpty { phase = .idle }
                }
        }
    }

    @ViewBuilder
    private var content: some View {
        switch phase {
        case .idle:
            ContentUnavailableView(
                "Find a Recipe",
                systemImage: "magnifyingglass",
                description: Text("Search for a dish or ingredient. Videos from your channels are shown first.")
            )
        case .loading:
            ProgressView("Searching…")
                .frame(maxWidth: .infinity, maxHeight: .infinity)
        case .failed(let message):
            ContentUnavailableView {
                Label("Search Didn't Work", systemImage: "exclamationmark.magnifyingglass")
            } description: {
                Text(message)
            } actions: {
                Button("Try Again") { Task { await run() } }
                    .buttonStyle(.borderedProminent)
            }
        case .loaded(let response) where response.results.isEmpty:
            ContentUnavailableView.search(text: response.query)
        case .loaded(let response):
            List {
                Section {
                    ForEach(response.results) { video in
                        VideoRow(video: video).favoriteChannelActions(for: video)
                    }
                } footer: {
                    let mine = response.results.filter(\.channel.approved).count
                    Text(mine == 0
                         ? "None of these are from your channels."
                         : "\(mine) of \(response.results.count) from your channels, shown first.")
                }
            }
        }
    }

    private func run() async {
        let text = query.trimmingCharacters(in: .whitespacesAndNewlines)
        guard text.count >= 2 else { return }
        phase = .loading
        do {
            phase = .loaded(try await api.search(text))
        } catch let error where error.isCancellation {
            phase = .idle
        } catch {
            phase = .failed(error.localizedDescription)
        }
    }
}

#Preview("Results") {
    SearchView(
        api: APIClient(),
        query: "paneer",
        initialPhase: .loaded(SearchResponse(query: "paneer", cached: true, results: FeedVideo.samples))
    )
    .environment(FavoritesStore())
}

#Preview("Start") {
    SearchView(api: APIClient())
        .environment(FavoritesStore())
}

#Preview("No results") {
    SearchView(
        api: APIClient(),
        query: "zzzz",
        initialPhase: .loaded(SearchResponse(query: "zzzz", cached: false, results: []))
    )
    .environment(FavoritesStore())
}

#Preview("Quota used up") {
    SearchView(
        api: APIClient(),
        query: "dal",
        initialPhase: .failed("Foooood has used today's YouTube searches. Tonight's picks still work; searching resets at midnight Pacific time.")
    )
    .environment(FavoritesStore())
}
