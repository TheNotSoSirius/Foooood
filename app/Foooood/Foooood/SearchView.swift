//
//  SearchView.swift
//  Foooood
//
//  Recipe search (inside Tonight since 2026-12-20): your saved and cooked recipes, and a search of YouTube for a
//  dish or ingredient.
//  Searches run when the person presses Search, not while typing, because each new search uses one of
//  the day's YouTube searches.
//

import SwiftUI

struct SearchView: View {
    let api: APIClient
    private var favorites: FavoritesStore { .shared }
    private var prefs: PreferencesStore { .shared }
    @State private var query: String
    @State private var phase: LoadPhase<SearchResponse>

    /// Pushed inside another screen's navigation (Tonight): no navigation of its own, and Tonight opens the recipes.
    var embedded = false

    init(api: APIClient, embedded: Bool = false, query: String = "", initialPhase: LoadPhase<SearchResponse> = .idle) {
        self.api = api
        self.embedded = embedded
        _query = State(initialValue: query)
        _phase = State(initialValue: initialPhase)
    }

    var body: some View {
        if embedded {
            page // titled by sectionTitle (iPhone); on the Mac the window keeps the section's name
        } else {
            AdaptiveNavigation(placeholder: "Pick a Recipe") {
                page
                    .navigationDestination(for: FeedVideo.self) { video in
                        RecipeView(video: video, api: api)
                    }
            }
        }
    }

    private var page: some View {
            content
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .sectionTitle("Search")
                #if os(macOS)
                // On the Mac the box sits in the page: a toolbar search field would stay in the window's toolbar
                // while another section shows (the Mac keeps all three sections alive).
                .safeAreaInset(edge: .top, spacing: 0) { macSearchField }
                #else
                .searchable(text: $query, prompt: "Dish or ingredient, like paneer")
                .searchSuggestions {
                    // Recent searches when the box is empty; otherwise dishes, ingredients and recent searches.
                    let typed = query.trimmingCharacters(in: .whitespaces)
                    let suggestions = typed.isEmpty ? Array(Autocomplete.recentSearches.prefix(6)) : Autocomplete.searches(typed)
                    ForEach(suggestions, id: \.self) { suggestion in
                        Button {
                            query = suggestion
                            Task { await run() }
                        } label: {
                            Label(suggestion, systemImage: typed.isEmpty ? "clock.arrow.circlepath" : "magnifyingglass")
                        }
                    }
                }
                #endif
                .navigationDestination(for: KeptLink.self) { link in
                    RecipeView(video: link.video, api: api, refreshIfStale: link.stale)
                }
                .onSubmit(of: .search) { Task { await run() } }
                .onChange(of: query) { _, new in
                    if new.trimmingCharacters(in: .whitespaces).isEmpty { phase = .idle }
                }
    }

    #if os(macOS)
    private var macSearchField: some View {
        HStack(spacing: 8) {
            Image(systemName: "magnifyingglass").foregroundStyle(.secondary)
            TextField("Dish or ingredient, like paneer", text: $query)
                .textFieldStyle(.plain)
                .macSuggestions(query.trimmingCharacters(in: .whitespaces).isEmpty ? [] : Autocomplete.searches(query))
                .onSubmit { Task { await run() } }
            if !query.isEmpty {
                Button("Clear", systemImage: "xmark.circle.fill") { query = "" }
                    .labelStyle(.iconOnly)
                    .buttonStyle(.plain)
                    .foregroundStyle(.secondary)
            }
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
        .glassEffect(.regular, in: .capsule)
        .padding(.horizontal, 16)
        .padding(.vertical, 8)
    }
    #endif

    @ViewBuilder
    private var content: some View {
        switch phase {
        case .idle:
            SavedShelf(api: api)
        case .loading:
            ProgressView("Searching and reading recipes…")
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
            let sections = Self.sections(for: response.results)
            List {
                ForEach(sections, id: \.title) { section in
                    Section {
                        ForEach(section.videos) { video in
                            NavigationLink(value: video) {
                                VideoRow(video: video)
                            }
                            .favoriteChannelActions(for: video)
                        }
                    } header: {
                        Label {
                            Text(section.title).dishTitle(.title3).foregroundStyle(.primary)
                        } icon: {
                            Image(systemName: section.symbol)
                                .foregroundStyle(section.symbol == "crown.fill" ? Theme.saffron : section.symbol == "star.fill" ? Theme.gold : .secondary)
                        }
                        .textCase(nil)
                    } footer: {
                        if section.title == sections.last?.title, let warnings = response.warnings, !warnings.isEmpty {
                            Text(warnings.joined(separator: " "))
                        }
                    }
                }
            }
            .themedList()
        }
    }

    private struct ResultSection {
        let title: String
        let symbol: String
        let videos: [FeedVideo]
    }

    /// Top pick, then favorites, then your other channels, then the rest of YouTube.
    private static func sections(for results: [FeedVideo]) -> [ResultSection] {
        let top = results.filter { $0.group == "top_pick" }
        let groups: [(String, String, [FeedVideo])] = [
            ("Top Pick · \(top.first?.channel.title ?? FavoritesStore.shared.topName ?? "Top Channel")", "crown.fill", top),
            ("From Your Favorites", "star.fill", results.filter { $0.group == "favorite" }),
            ("From Your Channels", "checkmark.seal.fill", results.filter { $0.group == "channel" }),
            ("More on YouTube", "play.rectangle", results.filter { $0.group == "other" || $0.group == nil }),
        ]
        return groups.filter { !$0.2.isEmpty }.map { ResultSection(title: $0.0, symbol: $0.1, videos: $0.2) }
    }

    private func run() async {
        let text = query.trimmingCharacters(in: .whitespacesAndNewlines)
        guard text.count >= 2 else { return }
        Autocomplete.recordSearch(text)
        phase = .loading
        do {
            phase = .loaded(try await api.search(
                text,
                topChannel: FavoritesStore.topChannelID,
                favorites: favorites.sortedIDs,
                preferences: prefs.queryItems
            ))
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
        initialPhase: .loaded(SearchResponse(query: "paneer", cached: true, results: [
            { var v = FeedVideo.samples[1]; v.group = "top_pick"; return v }(),
            { var v = FeedVideo.samples[0]; v.group = "favorite"; return v }(),
            { var v = FeedVideo.samples[2]; v.group = "other"; return v }(),
        ]))
    )
    .environment(FavoritesStore())
        .environment(PreferencesStore())
}

#Preview("Start") {
    SearchView(api: APIClient())
        .environment(FavoritesStore())
        .environment(PreferencesStore())
}

#Preview("No results") {
    SearchView(
        api: APIClient(),
        query: "zzzz",
        initialPhase: .loaded(SearchResponse(query: "zzzz", cached: false, results: []))
    )
    .environment(FavoritesStore())
        .environment(PreferencesStore())
}

#Preview("Quota used up") {
    SearchView(
        api: APIClient(),
        query: "dal",
        initialPhase: .failed("Foooood has used today's YouTube searches. Tonight's picks still work; searching resets at midnight Pacific time.")
    )
    .environment(FavoritesStore())
        .environment(PreferencesStore())
}
