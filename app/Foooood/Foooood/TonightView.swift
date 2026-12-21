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
    /// False while this screen sits hidden behind another Mac section; its toolbar then stays out of the window.
    @Environment(\.sectionActive) private var sectionActive
    let api: APIClient
    private var favorites: FavoritesStore { .shared }
    private var prefs: PreferencesStore { .shared }
    @Environment(\.modelContext) private var context
    @State private var showingPreferences = false
    @State private var phase: LoadPhase<[FeedVideo]>
    @State private var showingFavorites = false
    @State private var warnings: [String] = []
    /// Tonight's Top 3 (server-ranked; not repeated in the list).
    @State private var picks: [FeedVideo] = []
    private let history = PickHistory()
    @Query private var inventory: [InventoryItem]
    /// "Cook from what I have": every loaded dish, fewest missing ingredients first.
    @State private var fromWhatIHave = false
    @State private var showingWeek = false
    /// Recipe search, pushed inside Tonight (the magnifier, ⌘F, foooood://recipes).
    @State private var showingSearch = false
    /// Optional so previews work without it.
    private var router: AppRouter? { .shared }
    @Query private var kept: [KeptRecipe]
    private var plannedTonight: [FeedVideo] {
        kept.filter { $0.plannedFor.map(Calendar.current.isDateInToday) ?? false }.compactMap(\.video)
    }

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
        AdaptiveNavigation(placeholder: "Tonight's Dinner") {
            content
                .sectionTitle("Tonight")
                .toolbar { if sectionActive {
                    ToolbarItem(placement: .primaryAction) {
                        // Opens recipe Search here in Tonight (YouTube search, with your saved recipes until you type).
                        Button("Search", systemImage: "magnifyingglass") { showingSearch = true }
                            .help("Search YouTube for a recipe")
                    }
                    ToolbarItem(placement: .primaryAction) {
                        Button(fromWhatIHave ? "All Dinners" : "Cook From What I Have",
                               systemImage: fromWhatIHave ? "basket.fill" : "basket") {
                            withAnimation { fromWhatIHave.toggle() }
                        }
                        .help("Dishes you can make with what's At Home")
                    }
                    ToolbarItem(placement: .primaryAction) {
                        Button("This Week", systemImage: "calendar") { showingWeek = true }
                            .help("Your dinner plan for the next 7 days")
                    }
                    ToolbarItem(placement: .primaryAction) {
                        Menu("More", systemImage: "ellipsis.circle") {
                            Button("Favorites", systemImage: "star") { showingFavorites = true }
                            Button("Preferences", systemImage: "slider.horizontal.3") { showingPreferences = true }
                            Button("Refresh", systemImage: "arrow.clockwise") {
                                Task { await load() }
                            }
                            .disabled(isLoading)
                        }
                    }
                } }
                .sheet(isPresented: $showingFavorites) {
                    FavoritesSheet(api: api)
                }
                .sheet(isPresented: $showingPreferences) {
                    PreferencesView()
                }
                .sheet(isPresented: $showingWeek) {
                    WeekPlanView(api: api)
                        #if os(macOS)
                        .frame(minWidth: 480, minHeight: 600)
                        #endif
                }
                .navigationDestination(for: FeedVideo.self) { video in
                    RecipeView(video: video, api: api)
                }
                .navigationDestination(isPresented: $showingSearch) {
                    SearchView(api: api, embedded: true)
                }
                .onChange(of: router?.searchRequest) { showingSearch = true }
        }
        // Runs on first appearance and again whenever the favorites change,
        // so a newly starred channel's videos are fetched to the top.
        // Runs on first appearance and again whenever favorites or preferences change.
        .task(id: reloadKey) {
            if case .loaded = phase, !changedSinceLoad { return }
            await load()
        }
        // The other device's Top 3 history or cooked dishes arrived: if that changes what to avoid, ask again,
        // so both devices show the same Top 3.
        .onReceive(NotificationCenter.default.publisher(for: .fooooodSettingsSynced)) { _ in
            guard case .loaded = phase, currentAvoid != loadedAvoid else { return }
            Task { await load() }
        }
    }

    /// Favorites + preferences: when this changes, Tonight reloads.
    private var reloadKey: String { favorites.sortedIDs.joined(separator: ",") + "|" + prefs.signature }
    @State private var loadedKey: String?
    @State private var loadedAvoid: [String] = []
    /// Earlier days' picks (from both devices) and anything cooked in the last two weeks stay out of the Top 3.
    private var currentAvoid: [String] { Array(Set(history.avoidList() + context.recentlyCookedIDs())).sorted() }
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
        case .loaded(let videos) where fromWhatIHave:
            haveList(picks + videos)
        case .loaded(let videos):
            // Grouped here as well as on the server, so starring a channel moves it up instantly.
            // Your Food Lab (the top channel) always leads, even among favorites.
            let isTop = { (v: FeedVideo) in v.channel.id == FavoritesStore.topChannelID }
            let favoriteVideos = videos.filter(isTop) + videos.filter { !isTop($0) && favorites.contains($0.channel.id) }
            let otherVideos = videos.filter { !isTop($0) && !favorites.contains($0.channel.id) }
            List {
                if !plannedTonight.isEmpty {
                    Section {
                        ForEach(plannedTonight) { video in
                            NavigationLink(value: video) { VideoRow(video: video) }
                        }
                    } header: {
                        SectionHeading(title: "Planned for Tonight", color: Theme.saffron)
                    }
                }
                if !picks.isEmpty {
                    Section {
                        PickCarousel(picks: picks, stock: stock)
                            .listRowInsets(EdgeInsets())
                            .listRowBackground(Color.clear)
                    }
                }
                let useItUp = useItUpDishes(picks + videos)
                if !useItUp.isEmpty {
                    Section {
                        ForEach(useItUp, id: \.0.id) { video, status in
                            NavigationLink(value: video) {
                                VStack(alignment: .leading, spacing: 4) {
                                    VideoRow(video: video)
                                    Label("Uses your \(status.usesSoon.formatted(.list(type: .and)).lowercased())", systemImage: "clock.badge.exclamationmark")
                                        .font(.caption.weight(.semibold))
                                        .foregroundStyle(Theme.chili)
                                }
                            }
                        }
                    } header: {
                        SectionHeading(title: "Use It Up", color: Theme.chili)
                    }
                }
                if !favoriteVideos.isEmpty {
                    Section {
                        rows(favoriteVideos)
                    } header: {
                        SectionHeading(title: "From Your Favorites")
                    }
                }
                if !otherVideos.isEmpty {
                    Section {
                        rows(otherVideos)
                    } header: {
                        SectionHeading(title: favoriteVideos.isEmpty && picks.isEmpty ? "Your Channels" : "More From Your Channels")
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

    private var stock: KitchenStock { KitchenStock(inventory) }

    /// Unique by id, keeping the first (the Top 3 come first).
    private func unique(_ videos: [FeedVideo]) -> [FeedVideo] {
        var seen = Set<String>()
        return videos.filter { seen.insert($0.id).inserted }
    }

    /// Up to 4 dishes that use something At Home that goes bad within 2 days, most of it used first.
    private func useItUpDishes(_ videos: [FeedVideo]) -> [(FeedVideo, KitchenStock.Status)] {
        let stock = stock
        guard !stock.isEmpty else { return [] }
        return unique(videos)
            .compactMap { v -> (FeedVideo, KitchenStock.Status)? in
                guard let status = stock.status(of: v.recipe), !status.usesSoon.isEmpty else { return nil }
                return (v, status)
            }
            .sorted { ($0.1.usesSoon.count, -$0.1.missingCount) > ($1.1.usesSoon.count, -$1.1.missingCount) }
            .prefix(4)
            .map { $0 }
    }

    @ViewBuilder
    private func haveList(_ videos: [FeedVideo]) -> some View {
        let stock = stock
        let ranked = unique(videos)
            .compactMap { v -> (FeedVideo, KitchenStock.Status)? in
                guard let status = stock.status(of: v.recipe) else { return nil }
                return (v, status)
            }
            .sorted { a, b in
                a.1.missingCount != b.1.missingCount ? a.1.missingCount < b.1.missingCount
                    : Double(a.1.have) / Double(a.1.total) > Double(b.1.have) / Double(b.1.total)
            }
        if stock.isEmpty {
            ContentUnavailableView {
                Label("Nothing At Home Yet", systemImage: "basket")
            } description: {
                Text("Check things off your shopping list, or add them in Kitchen › At Home, and dishes you can make show up here.")
            } actions: {
                Button("Show All Dinners") { withAnimation { fromWhatIHave = false } }
            }
        } else {
            List {
                Masthead(leading: "From what you have", trailing: "\(ranked.count) dishes")
                    .mastheadRow()
                Section {
                    ForEach(ranked, id: \.0.id) { video, status in
                        NavigationLink(value: video) {
                            VStack(alignment: .leading, spacing: 4) {
                                VideoRow(video: video)
                                HaveLine(status: status)
                            }
                        }
                    }
                } footer: {
                    Text("Counts what's At Home plus staples you've marked Have It. Optional ingredients don't count.")
                }
            }
            .themedList()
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
            let avoid = currentAvoid
            loadedAvoid = avoid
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
            DishIndex.save(picks + response.results)
            await WidgetBridge.saveTonight(picks.first)
        } catch let error where error.isCancellation {
            phase = previous
        } catch {
            // Keep showing the last good list if a refresh fails.
            if case .loaded = previous { phase = previous } else { phase = .failed(error.localizedDescription) }
        }
    }
}

/// Tonight's Top 3, then more top dinners from the favorite channels, as big cards to swipe through.
struct PickCarousel: View {
    let picks: [FeedVideo]
    var stock: KitchenStock? = nil
    @State private var current: String?
    /// The Top 3 last time Tonight was opened; a different Top 3 gets a shine on its first card.
    @AppStorage("lastSeenTop3") private var lastSeenTop3 = ""
    @State private var isNew = false

    private var top3Signature: String { picks.filter { $0.pickGroup != "favorite" }.map(\.id).joined(separator: ",") }

    private var index: Int { picks.firstIndex { $0.id == current } ?? 0 }
    private var inTop3: Bool { picks.indices.contains(index) ? picks[index].pickGroup != "favorite" : true }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            // Menu-style masthead: the date and the edition, over a hairline.
            HStack(alignment: .firstTextBaseline) {
                Text(Date.now.formatted(.dateTime.weekday(.wide).month(.abbreviated).day()).uppercased())
                Spacer()
                Text(isNew ? "NEW TONIGHT" : "DINNER EDITION")
                    .foregroundStyle(isNew ? Theme.saffron : .secondary)
            }
            .font(.caption.weight(.semibold))
            .tracking(1.4)
            .foregroundStyle(.secondary)
            .padding(.bottom, 6)
            .overlay(alignment: .bottom) { Rectangle().fill(.primary.opacity(0.8)).frame(height: 1) }
            .padding(.horizontal, 16)

            HStack(spacing: 10) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(inTop3 ? "Tonight's Top 3" : "More From Your Favorites")
                        .dishTitle(.title2)
                        .contentTransition(.opacity)
                        .animation(.default, value: inTop3)
                    Text("\(index + 1) of \(picks.count)")
                        .font(.caption.weight(.semibold).monospacedDigit())
                        .foregroundStyle(inTop3 ? Theme.saffron : Theme.gold)
                }
                Spacer(minLength: 4)
            }
            .padding(.horizontal, 16)

            ScrollView(.horizontal) {
                LazyHStack(spacing: 12) {
                    ForEach(picks) { video in
                        NavigationLink(value: video) {
                            PickCard(video: video, have: stock?.status(of: video.recipe))
                                .shine(isNew && video.id == picks.first?.id)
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
            .onAppear {
                guard !top3Signature.isEmpty, top3Signature != lastSeenTop3 else { return }
                isNew = !lastSeenTop3.isEmpty // not on the very first launch
                lastSeenTop3 = top3Signature
            }
            .sensoryFeedback(.success, trigger: isNew) { _, new in new }

            // Page dots: the Top 3 in saffron, the extra favorites in gold.
            HStack(spacing: 6) {
                ForEach(picks.indices, id: \.self) { i in
                    Capsule()
                        .fill(i == index ? (picks[i].pickGroup == "favorite" ? Theme.gold : Theme.saffron) : Color.secondary.opacity(0.3))
                        .frame(width: i == index ? 18 : 6, height: 6)
                }
            }
            .animation(.snappy, value: index)
            .frame(maxWidth: .infinity)
            .accessibilityHidden(true)
        }
        .padding(.vertical, 8)
    }
}

/// One Top 3 pick: the photo with the dish name over it, why it was picked, and the basics.
struct PickCard: View {
    let video: FeedVideo
    var have: KitchenStock.Status? = nil

    private func chips(withRegion: Bool) -> some View {
        HStack(spacing: 6) {
            if let minutes = video.recipe?.totalMinutes { Chip(text: "\(minutes) min", systemImage: "clock") }
            if withRegion, let region = video.recipe?.region { Chip(text: region, color: Theme.chili) }
            Chip(text: video.recipe?.diet == "egg" ? "Egg" : "Veg", systemImage: "leaf", color: Theme.herb)
            if video.recipe?.watchOnly == true { Chip(text: "In the video", systemImage: "play.circle", color: .white) }
            if let have, have.have > 0 {
                Chip(text: "Have \(have.have)/\(have.total)", systemImage: "basket.fill", color: Theme.gold)
            }
        }
        .fixedSize()
    }

    var body: some View {
        // Photo first, the dish name on a dark glass panel over it.
        Color.black
            .aspectRatio(4 / 5, contentMode: .fit)
            .overlay(alignment: .top) {
                AsyncImage(url: video.thumbnailUrl) { phase in
                    if let image = phase.image {
                        image.resizable().scaledToFill()
                    } else {
                        Rectangle().fill(Color.white.opacity(0.08))
                            .overlay { Image(systemName: "fork.knife").font(.largeTitle).foregroundStyle(.white.opacity(0.4)) }
                    }
                }
            }
            .clipped()
            .overlay(alignment: .topLeading) {
                if video.pickGroup == "favorite" {
                    Label("Favorite", systemImage: "star.fill")
                        .font(.caption.weight(.semibold))
                        .padding(.horizontal, 10)
                        .padding(.vertical, 5)
                        .background(.ultraThinMaterial, in: .capsule)
                        .foregroundStyle(.white)
                        .padding(12)
                }
            }
            .overlay(alignment: .bottom) {
                VStack(alignment: .leading, spacing: 8) {
                    if let channel = video.channel.title {
                        Text(channel.uppercased())
                            .font(.caption2.weight(.semibold))
                            .tracking(1.2)
                            .foregroundStyle(.white.opacity(0.75))
                    }
                    Text(video.displayTitle)
                        .dishTitle(.title2)
                        .foregroundStyle(.white)
                        .lineLimit(2)
                        .minimumScaleFactor(0.8)
                    // All the chips when they fit; otherwise the region goes first.
                    ViewThatFits(in: .horizontal) {
                        chips(withRegion: true)
                        chips(withRegion: false)
                    }
                    if let reason = video.pickReason {
                        Text(reason)
                            .font(.footnote)
                            .foregroundStyle(.white.opacity(0.8))
                            .lineLimit(2)
                    }
                }
                .padding(14)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(.ultraThinMaterial)
                .environment(\.colorScheme, .dark)
            }
            .clipShape(.rect(cornerRadius: 26))
            .shadow(color: .black.opacity(0.18), radius: 12, y: 5)
            .contentShape(.rect(cornerRadius: 26))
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

/// "Have 6 of 8 · missing cauliflower, ginger" (or "You have everything").
struct HaveLine: View {
    let status: KitchenStock.Status

    var body: some View {
        if status.missing.isEmpty {
            Label("You have everything", systemImage: "checkmark.seal.fill")
                .font(.caption.weight(.semibold))
                .foregroundStyle(Theme.herb)
        } else {
            Label {
                let count = Text("Have \(status.have) of \(status.total)").fontWeight(.semibold)
                let more = status.missing.count > 4 ? "…" : ""
                Text("\(count) · missing \(status.missing.prefix(4).formatted(.list(type: .and)))\(more)")
            } icon: {
                Image(systemName: "basket")
            }
            .font(.caption)
            .foregroundStyle(status.missingCount <= 2 ? Theme.herb : .secondary)
            .lineLimit(2)
        }
    }
}
