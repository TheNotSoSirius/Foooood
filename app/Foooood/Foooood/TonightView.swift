//
//  TonightView.swift
//  Foooood
//
//  Tonight's Top 3 dinner picks, then recent recipes from the approved channels (favorites first).
//  Picks shown on earlier days are sent as `avoid` so they aren't repeated for a week (PickHistory).
//

import SwiftData
import SwiftUI

struct TonightView: View {
    let api: APIClient
    @Environment(FavoritesStore.self) private var favorites
    @Environment(PreferencesStore.self) private var prefs
    @Environment(\.modelContext) private var context
    @State private var showingPreferences = false
    @State private var phase: LoadPhase<[FeedVideo]>
    @State private var showingFavorites = false
    @State private var warnings: [String] = []
    /// Tonight's Top 3 (server-ranked; not repeated in the list).
    @State private var picks: [FeedVideo] = []
    private let history = PickHistory()

    private var footerText: String {
        var lines = ["Swipe right on a video, or press and hold it, to add its channel to Favorites."]
        // Only the recipe-paused note is useful to the owner; channel fetch hiccups aren't.
        lines += warnings.filter { $0.contains("Recipes are paused") }
        return lines.joined(separator: "\n\n")
    }

    init(api: APIClient, initialPhase: LoadPhase<[FeedVideo]> = .idle) {
        self.api = api
        _phase = State(initialValue: initialPhase)
    }

    var body: some View {
        NavigationStack {
            content
                .navigationTitle("Tonight")
                .toolbar {
                    ToolbarItem(placement: .primaryAction) {
                        Button("Favorites", systemImage: "star") { showingFavorites = true }
                    }
                    ToolbarItem(placement: .primaryAction) {
                        Button("Preferences", systemImage: "slider.horizontal.3") { showingPreferences = true }
                    }
                    ToolbarItem(placement: .primaryAction) {
                        Button("Refresh", systemImage: "arrow.clockwise") {
                            Task { await load() }
                        }
                        .disabled(isLoading)
                    }
                }
                .sheet(isPresented: $showingFavorites) {
                    FavoritesSheet(api: api)
                }
                .sheet(isPresented: $showingPreferences) {
                    PreferencesView()
                }
                .navigationDestination(for: FeedVideo.self) { video in
                    RecipeView(video: video, api: api)
                }
        }
        // Runs on first appearance and again whenever the favorites change,
        // so a newly starred channel's videos are fetched to the top.
        // Runs on first appearance and again whenever favorites or preferences change.
        .task(id: reloadKey) {
            if case .loaded = phase, !changedSinceLoad { return }
            await load()
        }
    }

    /// Favorites + preferences: when this changes, Tonight reloads.
    private var reloadKey: String { favorites.sortedIDs.joined(separator: ",") + "|" + prefs.signature }
    @State private var loadedKey: String?
    private var changedSinceLoad: Bool { loadedKey != nil && loadedKey != reloadKey }

    @ViewBuilder
    private var content: some View {
        switch phase {
        case .idle, .loading:
            ProgressView("Finding dinner ideas and reading recipes…")
                .frame(maxWidth: .infinity, maxHeight: .infinity)
        case .failed(let message):
            ContentUnavailableView {
                Label("Couldn't Load Tonight", systemImage: "wifi.exclamationmark")
            } description: {
                Text(message)
            } actions: {
                Button("Try Again") { Task { await load() } }
                    .buttonStyle(.borderedProminent)
            }
        case .loaded(let videos) where videos.isEmpty && picks.isEmpty:
            ContentUnavailableView(
                "No New Videos",
                systemImage: "fork.knife",
                description: Text("Your channels haven't posted a recipe video in the last 60 days.")
            )
        case .loaded(let videos):
            // Grouped here as well as on the server, so starring a channel moves it up instantly.
            // Your Food Lab (the top channel) always leads, even among favorites.
            let isTop = { (v: FeedVideo) in v.channel.id == FavoritesStore.topChannelID }
            let favoriteVideos = videos.filter(isTop) + videos.filter { !isTop($0) && favorites.contains($0.channel.id) }
            let otherVideos = videos.filter { !isTop($0) && !favorites.contains($0.channel.id) }
            List {
                if !picks.isEmpty {
                    Section {
                        PickCarousel(picks: picks)
                            .listRowInsets(EdgeInsets())
                            .listRowBackground(Color.clear)
                    }
                }
                if !favoriteVideos.isEmpty {
                    Section {
                        rows(favoriteVideos)
                    } header: {
                        Label("Favorites", systemImage: "star.fill")
                            .foregroundStyle(Theme.gold)
                    }
                }
                if !otherVideos.isEmpty {
                    Section {
                        rows(otherVideos)
                    } header: {
                        Text(favoriteVideos.isEmpty && picks.isEmpty ? "Your Channels" : "More From Your Channels")
                    } footer: {
                        Text(footerText)
                    }
                }
            }
            .themedList()
            .refreshable { await load() }
            .animation(.default, value: favorites.sortedIDs)
        }
    }

    private func rows(_ videos: [FeedVideo]) -> some View {
        ForEach(videos) { video in
            NavigationLink(value: video) {
                VideoRow(video: video)
            }
            .favoriteChannelActions(for: video)
        }
    }

    private var isLoading: Bool {
        if case .loading = phase { true } else { false }
    }

    private func load() async {
        let previous = phase
        let favoriteIDs = favorites.sortedIDs
        let key = reloadKey
        if case .loaded = previous {} else { phase = .loading }
        do {
            // Earlier days' picks and anything cooked in the last two weeks stay out of the Top 3.
            let avoid = Array(Set(history.avoidList() + context.recentlyCookedIDs()))
            let response = try await api.tonight(
                topChannel: FavoritesStore.topChannelID,
                favorites: favoriteIDs,
                avoid: avoid,
                preferences: prefs.queryItems,
                morePicks: 9
            )
            warnings = response.warnings
            picks = response.picks ?? []
            // Only the Top 3 count as "shown" (the extra favorites' cards may never be swiped to).
            history.record(picks.filter { $0.pickGroup != "favorite" }.map(\.id))
            phase = .loaded(response.results)
            loadedKey = key
        } catch let error where error.isCancellation {
            phase = previous
        } catch {
            // Keep showing the last good list if a refresh fails.
            if case .loaded = previous { phase = previous } else { phase = .failed(error.localizedDescription) }
        }
    }
}

/// Tonight's Top 3, then more top dinners from the favorite channels, as big cards: swipe, or use Back / Next.
struct PickCarousel: View {
    let picks: [FeedVideo]
    @State private var current: String?

    private var index: Int { picks.firstIndex { $0.id == current } ?? 0 }
    private var inTop3: Bool { picks.indices.contains(index) ? picks[index].pickGroup != "favorite" : true }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 8) {
                Label(inTop3 ? "Tonight's Top 3" : "More From Your Favorites", systemImage: inTop3 ? "sparkles" : "star.fill")
                    .font(.headline)
                    .foregroundStyle(inTop3 ? Theme.saffron : Theme.gold)
                    .contentTransition(.opacity)
                    .animation(.default, value: inTop3)
                Spacer(minLength: 4)
                Text("\(index + 1) of \(picks.count)")
                    .font(.caption.monospacedDigit())
                    .foregroundStyle(.secondary)
                Button("Back", systemImage: "chevron.left") { go(-1) }
                    .labelStyle(.iconOnly)
                    .disabled(index == 0)
                Button("Next", systemImage: "chevron.right") { go(1) }
                    .labelStyle(.iconOnly)
                    .disabled(index >= picks.count - 1)
            }
            .buttonStyle(.bordered)
            .buttonBorderShape(.circle)
            .controlSize(.small)
            .padding(.horizontal, 16)

            ScrollView(.horizontal) {
                LazyHStack(spacing: 12) {
                    ForEach(picks) { video in
                        NavigationLink(value: video) {
                            PickCard(video: video)
                        }
                        .buttonStyle(.plain)
                        .favoriteChannelActions(for: video)
                        .containerRelativeFrame(.horizontal) { width, _ in min(width * 0.86, 520) }
                    }
                }
                .scrollTargetLayout()
                .padding(.vertical, 4)
            }
            .scrollPosition(id: $current)
            .scrollTargetBehavior(.viewAligned)
            .scrollIndicators(.hidden)
            .contentMargins(.horizontal, 16, for: .scrollContent)
        }
        .padding(.vertical, 8)
    }

    private func go(_ step: Int) {
        let next = max(0, min(picks.count - 1, index + step))
        withAnimation { current = picks[next].id }
    }
}

/// One Top 3 pick: the photo with the dish name over it, why it was picked, and the basics.
struct PickCard: View {
    let video: FeedVideo

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            ThumbnailView(url: video.thumbnailUrl, cornerRadius: 0)
                .overlay(alignment: .bottomLeading) {
                    LinearGradient(colors: [.clear, .black.opacity(0.75)], startPoint: .center, endPoint: .bottom)
                        .allowsHitTesting(false)
                    Text(video.displayTitle)
                        .dishTitle(.title3)
                        .foregroundStyle(.white)
                        .lineLimit(2)
                        .shadow(radius: 3)
                        .padding(12)
                }
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 8) {
                if let reason = video.pickReason {
                    Label(reason, systemImage: "sparkles")
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                        .lineLimit(2)
                }
                HStack(spacing: 6) {
                    if let minutes = video.recipe?.totalMinutes { Chip(text: "\(minutes) min", systemImage: "clock") }
                    if let region = video.recipe?.region { Chip(text: region, color: Theme.herb) }
                    if video.recipe?.watchOnly == true { Chip(text: "In the video", systemImage: "play.circle", color: .secondary) }
                }
            }
            .padding(12)
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .background(Theme.card)
        .clipShape(.rect(cornerRadius: 18))
        .shadow(color: .black.opacity(0.12), radius: 8, y: 3)
        .contentShape(.rect(cornerRadius: 18))
        .accessibilityElement(children: .ignore)
        .accessibilityLabel([video.displayTitle, video.pickReason].compactMap { $0 }.joined(separator: ". "))
        .accessibilityAddTraits(.isButton)
    }
}

/// A Top 3 pick: big picture, dish name, and why it was picked.
struct PickRow: View {
    let video: FeedVideo

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            ThumbnailView(url: video.thumbnailUrl, cornerRadius: 10)
                .frame(maxWidth: 560, alignment: .leading)
                .accessibilityHidden(true)
            Text(video.displayTitle)
                .font(.headline)
                .foregroundStyle(.primary)
            if let reason = video.pickReason {
                Label(reason, systemImage: "sparkles")
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
            }
            if video.recipe?.watchOnly == true {
                Label("Recipe in the video", systemImage: "play.circle")
                    .font(.caption.weight(.medium))
                    .foregroundStyle(.orange)
            }
        }
        .padding(.vertical, 6)
        .accessibilityElement(children: .combine)
    }
}

#Preview("Loaded") {
    TonightView(api: APIClient(), initialPhase: .loaded(FeedVideo.samples))
        .environment(FavoritesStore())
        .environment(PreferencesStore())
        .modelContainer(for: KeptRecipe.self, inMemory: true)
}

#Preview("Pick row") {
    var video = FeedVideo.samples[0]
    video.pickReason = "From Your Food Lab · 2.1× its usual views · 45 min"
    return List { PickRow(video: video) }
}

#Preview("Empty") {
    TonightView(api: APIClient(), initialPhase: .loaded([]))
        .environment(FavoritesStore())
        .environment(PreferencesStore())
        .modelContainer(for: KeptRecipe.self, inMemory: true)
}

#Preview("Error") {
    TonightView(api: APIClient(), initialPhase: .failed("The Internet connection appears to be offline."))
        .environment(FavoritesStore())
        .environment(PreferencesStore())
        .modelContainer(for: KeptRecipe.self, inMemory: true)
}
