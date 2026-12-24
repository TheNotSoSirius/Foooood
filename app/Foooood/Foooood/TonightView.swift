//
//  TonightView.swift
//  Foooood
//
//  Tonight's Top 10 dinner picks, then recent recipes from the approved channels (favorites first).
//  Picks shown on earlier days are sent as `avoid` so they aren't repeated for a week (PickHistory).
//

import Combine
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
    @State private var showingHousehold = false
    @State private var phase: LoadPhase<[FeedVideo]>
    @State private var showingFavorites = false
    @State private var warnings: [String] = []
    /// Tonight's Top 10 (server-ranked; not repeated in the list).
    @State private var picks: [FeedVideo] = []
    private let history = PickHistory()
    @Query private var inventory: [InventoryItem]
    /// The chip picked across the top of the feed ("Have It" is Cook From What I Have).
    @State private var filter: TonightFilter = .all
    /// The dish whose ingredients are being added to the shopping list (from a card's menu).
    @State private var addingToList: FeedVideo?
    /// The Top 10 last time Tonight loaded; a different Top 10 shows "New Tonight" in the masthead.
    @AppStorage("lastSeenTop3") private var lastSeenTop3 = ""
    @State private var isNewTop3 = false
    /// Refresh: true while the channels are being checked, then a short note on what changed.
    @State private var refreshing = false
    @State private var refreshNote: String?
    /// The channel list: a collapsible column on the Mac (remembered), a sheet on iPhone.
    @AppStorage("tonightChannelsShown") private var showChannels = true
    @State private var showingChannelsSheet = false
    /// The channel picked in the list; nil shows every channel.
    @State private var channelFilter: String?
    /// Every approved channel (from /v1/channels), so ones with nothing new tonight are listed too.
    @State private var channelInfos: [ChannelInfo] = []
    /// Big vegetarian-friendly channels to subscribe to, and the ones being added right now.
    @State private var suggestions: [SuggestedChannel] = []
    @State private var subscribing: Set<String> = []
    /// When the list last came from the server; after 30 minutes it's fetched again (the server then reads YouTube).
    @State private var loadedAt: Date?
    /// When the list on screen came from the server (now, or the saved copy's time when opened offline).
    @State private var listFrom: Date?
    /// Set while the server can't be reached and the saved list is showing.
    @State private var offlineSince: Date?
    /// The owner view's warnings (a daily total past 80%), shown on the owner's MacBook only.
    @State private var usageWarnings: [String] = []
    /// The server said this device can't see usage (not the owner's main device): stop asking.
    @State private var usageDenied = false
    @State private var showingWeek = false
    /// Recipe search, pushed inside Tonight (the magnifier, ⌘F, foooood://recipes).
    @State private var showingSearch = false
    /// Optional so previews work without it.
    private var router: AppRouter? { .shared }
    @Query private var kept: [KeptRecipe]
    private var plannedTonight: [FeedVideo] {
        kept.filter { ($0.plannedFor.map(Calendar.current.isDateInToday) ?? false) && $0.meal == .dinner }.compactMap(\.video)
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
                .brandTitle("Tonight")
                .toolbar { if sectionActive {
                    #if os(macOS)
                    ToolbarSpacer(.flexible) // pushes the buttons to the right edge, away from the logo
                    #endif
                    ToolbarItem(placement: .trailingActions) {
                        // Opens recipe Search here in Tonight (YouTube search, with your saved recipes until you type).
                        Button("Search", systemImage: "magnifyingglass") { showingSearch = true }
                            .help("Search YouTube for a recipe")
                    }
                    ToolbarItem(placement: .trailingActions) {
                        // Reads every channel from YouTube again now.
                        Button {
                            Task { await refresh() }
                        } label: {
                            if refreshing {
                                ProgressView().controlSize(.small)
                            } else {
                                Label("Refresh", systemImage: "arrow.clockwise")
                            }
                        }
                        .disabled(isLoading || refreshing)
                        .help("Check your channels on YouTube for new videos")
                        .accessibilityLabel(refreshing ? "Refreshing" : "Refresh")
                    }
                    ToolbarItem(placement: .trailingActions) {
                        Button("This Week", systemImage: "calendar") { showingWeek = true }
                            .help("Your dinner plan for the next 7 days")
                    }
                    ToolbarItem(placement: .trailingActions) {
                        Menu("More", systemImage: "ellipsis.circle") {
                            Button("Favorites", systemImage: "star") { showingFavorites = true }
                            Button("Preferences", systemImage: "slider.horizontal.3") { showingPreferences = true }
                            Button("Household", systemImage: "house.and.flag") { showingHousehold = true }
                            Divider()
                            Button("App Guide", systemImage: "questionmark.circle") { AppGuide.shared.start() }
                        }
                    }
                } }
                .sheet(isPresented: $showingFavorites) {
                    FavoritesSheet(api: api)
                }
                .sheet(isPresented: $showingChannelsSheet) {
                    NavigationStack {
                        ChannelSidebar(entries: channelEntries, selection: $channelFilter,
                                       suggestions: suggestions, subscribing: subscribing,
                                       onSubscribe: { id, name in Task { await subscribe(id: id, name: name) } },
                                       onUnsubscribe: { e in Task { await unsubscribe(e) } },
                                       find: { try await api.findChannels($0) },
                                       subscribedIDs: Set(channelInfos.map(\.id))) { showingChannelsSheet = false }
                            .navigationTitle("Channels")
                            #if os(iOS)
                            .navigationBarTitleDisplayMode(.inline)
                            #endif
                            .toolbar {
                                ToolbarItem(placement: .confirmationAction) { Button("Done") { showingChannelsSheet = false } }
                            }
                    }
                    #if os(macOS)
                    .frame(minWidth: 380, minHeight: 520)
                    #endif
                    .presentationDetents([.medium, .large])
                }
                .sheet(item: $addingToList) { video in
                    AddToListSheet(recipeTitle: video.displayTitle, ingredients: video.recipe?.ingredients ?? [])
                }
                .sheet(isPresented: $showingPreferences) {
                    PreferencesView()
                }
                .sheet(isPresented: $showingHousehold) {
                    HouseholdSheet()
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
        // The other device's Top 10 history or cooked dishes arrived: if that changes what to avoid, ask again,
        // so both devices show the same Top 10.
        // Every 30 minutes while the app is open (also after waking from sleep): checked every 5 minutes.
        .onReceive(Timer.publish(every: 300, on: .main, in: .common).autoconnect()) { _ in
            guard case .loaded = phase, !refreshing, let loadedAt, Date.now.timeIntervalSince(loadedAt) >= 1800 else { return }
            Task { await load() }
        }
        .onReceive(NotificationCenter.default.publisher(for: .fooooodSettingsSynced)) { _ in
            guard case .loaded = phase, currentAvoid != loadedAvoid else { return }
            Task { await load() }
        }
    }

    /// Favorites + preferences: when this changes, Tonight reloads.
    private var reloadKey: String {
        favorites.sortedIDs.joined(separator: ",") + "|" + (FavoritesStore.topChannelID ?? "") + "|" + prefs.signature
    }
    @State private var loadedKey: String?
    @State private var loadedAvoid: [String] = []
    /// Earlier days' picks (from both devices) and anything cooked in the last two weeks stay out of the Top 10.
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
            if channelInfos.isEmpty {
                ContentUnavailableView {
                    Label("Pick Some Channels", systemImage: "play.rectangle.on.rectangle")
                } description: {
                    Text("Tonight's dinner ideas come from the YouTube cooking channels you follow. Pick a few to get started.")
                } actions: {
                    Button("Pick Channels") { showingChannelsSheet = true }
                        .buttonStyle(.borderedProminent)
                        .tint(Theme.saffron)
                }
            } else {
                ContentUnavailableView(
                    "No New Videos",
                    systemImage: "fork.knife",
                    description: Text("Your channels haven't posted a recipe video in the last 60 days.")
                )
            }
        case .loaded(let videos):
            feed(videos)
        }
    }

    private var stock: KitchenStock { KitchenStock(inventory) }

    /// Unique by id, keeping the first (the Top 10 come first).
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

    // MARK: - The feed

    private var sideMargin: CGFloat {
        #if os(macOS)
        24
        #else
        16
        #endif
    }

    /// One big card per row on iPhone; as many as fit (3–4) on the Mac.
    private var columns: [GridItem] {
        #if os(macOS)
        [GridItem(.adaptive(minimum: 280), spacing: 20, alignment: .top)]
        #else
        [GridItem(.adaptive(minimum: 320), spacing: 16, alignment: .top)]
        #endif
    }

    /// The feed, with the channel list beside it on the Mac when shown.
    @ViewBuilder
    private func feed(_ videos: [FeedVideo]) -> some View {
        #if os(macOS)
        HStack(spacing: 0) {
            if showChannels {
                ChannelSidebar(entries: channelEntries, selection: $channelFilter,
                               suggestions: suggestions, subscribing: subscribing,
                               onSubscribe: { id, name in Task { await subscribe(id: id, name: name) } },
                               onUnsubscribe: { e in Task { await unsubscribe(e) } },
                               find: { try await api.findChannels($0) },
                               subscribedIDs: Set(channelInfos.map(\.id)))
                    .frame(width: 270)
                    .safeAreaPadding(.bottom, 80) // clear of the floating tab bar
                    .transition(.move(edge: .leading).combined(with: .opacity))
                Divider()
            }
            feedScroll(videos)
        }
        #else
        feedScroll(videos)
        #endif
    }

    private var channelsButtonActive: Bool {
        #if os(macOS)
        showChannels || channelFilter != nil
        #else
        channelFilter != nil
        #endif
    }

    private func toggleChannels() {
        #if os(macOS)
        withAnimation(.snappy) { showChannels.toggle() }
        #else
        showingChannelsSheet = true
        #endif
    }

    /// Subscribe: the server approves the channel, then Tonight reloads and reads its uploads right away.
    /// Subscribe to a suggested channel or one found with the search bar.
    private func subscribe(id: String, name: String) async {
        subscribing.insert(id)
        defer { subscribing.remove(id) }
        do {
            try await api.subscribe(channelID: id)
            withAnimation { suggestions.removeAll { $0.id == id } }
            if let infos = try? await api.channels() { channelInfos = infos }
            await load()
            withAnimation { refreshNote = "Subscribed to \(name). Recipes appear as they're read." }
        } catch {
            let reason = (error as? APIError).flatMap(\.errorDescription)
            withAnimation { refreshNote = reason ?? "Couldn't subscribe to \(name). Try again." }
        }
        try? await Task.sleep(for: .seconds(4))
        withAnimation { refreshNote = nil }
    }

    private func unsubscribe(_ entry: ChannelEntry) async {
        do {
            try await api.unsubscribe(channelID: entry.id)
            if channelFilter == entry.id { withAnimation { channelFilter = nil } }
            if let infos = try? await api.channels() { channelInfos = infos }
            if let found = try? await api.suggestedChannels() { suggestions = found }
            await load()
        } catch {
            withAnimation { refreshNote = "Couldn't unsubscribe. Try again." }
            try? await Task.sleep(for: .seconds(3))
            withAnimation { refreshNote = nil }
        }
    }

    /// Every approved channel with tonight's video count: Your Food Lab, then favorites, then the rest (A–Z).
    private var channelEntries: [ChannelEntry] {
        guard case .loaded(let videos) = phase else { return [] }
        let all = unique(picks + videos)
        var counts: [String: Int] = [:]
        var known: [String: FeedVideo.Channel] = [:]
        for v in all {
            counts[v.channel.id, default: 0] += 1
            if known[v.channel.id]?.logoUrl == nil { known[v.channel.id] = v.channel }
        }
        var ids = channelInfos.map(\.id)
        for v in all where v.channel.approved && !ids.contains(v.channel.id) { ids.append(v.channel.id) }
        let infos = Dictionary(channelInfos.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
        let entries = ids.map { id -> ChannelEntry in
            let info = infos[id]
            let seen = known[id]
            let channel = FeedVideo.Channel(
                id: id, title: info?.name ?? seen?.title, approved: true, logoUrl: info?.logoUrl ?? seen?.logoUrl
            )
            return ChannelEntry(channel: channel, count: counts[id] ?? 0,
                                isTop: id == FavoritesStore.topChannelID, isFavorite: favorites.contains(id),
                                fromSuggestions: info?.suggested == 1)
        }
        // Only channels with videos tonight (owner's ask), plus the picked one and ones just subscribed to,
        // whose recipes are still being read.
        .filter { $0.count > 0 || $0.id == channelFilter || $0.fromSuggestions }
        return entries.sorted { a, b in
            if a.isTop != b.isTop { return a.isTop }
            if a.isFavorite != b.isFavorite { return a.isFavorite }
            return a.name.localizedCaseInsensitiveCompare(b.name) == .orderedAscending
        }
    }

    private func feedScroll(_ videos: [FeedVideo]) -> some View {
        let stock = stock
        let shown = groups(videos, filter: filter)
        let available = TonightFilter.allCases.filter { f in
            f == .all || f == .have || f == filter || groups(videos, filter: f).contains { !$0.items.isEmpty }
        }
        let nothing = shown.allSatisfy { $0.items.isEmpty }
        return ScrollView {
            LazyVStack(alignment: .leading, spacing: 22) {
                if filter == .have && stock.isEmpty {
                    ContentUnavailableView {
                        Label("Nothing At Home Yet", systemImage: "basket")
                    } description: {
                        Text("Check things off your shopping list, or add them in Kitchen › At Home, and dishes you can make show up here.")
                    } actions: {
                        Button("Show All Dinners") { withAnimation { filter = .all } }
                    }
                } else if nothing {
                    ContentUnavailableView {
                        Label("No Dinners Here", systemImage: "fork.knife")
                    } description: {
                        Text("Nothing in tonight's videos fits \(filter.title).")
                    } actions: {
                        Button("Show All Dinners") { withAnimation { filter = .all } }
                    }
                }
                ForEach(shown) { group in
                    VStack(alignment: .leading, spacing: 12) {
                        if let title = group.title {
                            SectionHeading(title: title, color: group.color)
                        }
                        LazyVGrid(columns: columns, alignment: .leading, spacing: 26) {
                            ForEach(group.items) { item in
                                NavigationLink(value: item.video) {
                                    FeedCard(item: item, have: stock.status(of: item.video.recipe))
                                        .guideTarget(group.id == shown.first?.id && item.id == group.items.first?.id ? .firstDish : nil)
                                }
                                .buttonStyle(.plain)
                                .contextMenu { cardMenu(item.video) }
                            }
                        }
                    }
                }
                if filter == .have && !stock.isEmpty {
                    Text("Counts what's At Home plus staples you've marked Have It. Optional ingredients don't count.")
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                } else if filter == .all {
                    Text(footerText)
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                }
            }
            .padding(.horizontal, sideMargin)
            .padding(.vertical, 12)
        }
        .background(Theme.page)
        // Frozen top (owner's ask, 2026-12-22): the Channels button and chips (and the offline / channel bars)
        // stay put while the cards scroll.
        .safeAreaInset(edge: .top, spacing: 0) {
            VStack(alignment: .leading, spacing: 12) {
                if !usageWarnings.isEmpty {
                    NavigationLink {
                        UsageView()
                    } label: {
                        HStack(spacing: 10) {
                            Image(systemName: "exclamationmark.triangle.fill").foregroundStyle(.orange)
                            Text(usageWarnings.count == 1 ? usageWarnings[0] : "\(usageWarnings[0]) · \(usageWarnings.count - 1) more")
                                .font(.subheadline.weight(.semibold))
                                .lineLimit(2)
                            Spacer(minLength: 8)
                            Image(systemName: "chevron.right").font(.caption.weight(.semibold)).foregroundStyle(.secondary)
                        }
                        .padding(12)
                        .background(Color.orange.opacity(0.12), in: .rect(cornerRadius: 12))
                        .contentShape(.rect)
                    }
                    .buttonStyle(.plain)
                    .accessibilityHint("Opens Usage")
                }
                if let offlineSince {
                    // No connection: say how old the list is, with a way to try again.
                    HStack(spacing: 10) {
                        Label("Offline · showing the list from \(offlineSince.formatted(.relative(presentation: .named)))",
                              systemImage: "wifi.slash")
                            .font(.subheadline.weight(.semibold))
                            .foregroundStyle(.secondary)
                        Spacer(minLength: 8)
                        Button("Try Again") { Task { await refresh() } }
                            .buttonStyle(.bordered)
                            .controlSize(.small)
                            .disabled(refreshing)
                    }
                    .padding(12)
                    .background(Color.primary.opacity(0.06), in: .rect(cornerRadius: 12))
                }
                if let channelFilter, let entry = channelEntries.first(where: { $0.id == channelFilter }) {
                    ChannelFilterBar(entry: entry) { withAnimation(.snappy) { self.channelFilter = nil } }
                }
                // The Channels button sits left of "All" (owner's ask): the side list on the Mac, a sheet on iPhone.
                FilterChips(filters: available, selection: $filter, margin: sideMargin,
                            channelsActive: channelsButtonActive, onChannels: toggleChannels)
                    .guideTarget(.chips)
            }
            .padding(.horizontal, sideMargin)
            .padding(.vertical, 10)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Theme.page)
            .overlay(alignment: .bottom) { Rectangle().fill(.separator).frame(height: 1) } // a bare Divider here drew a vertical line on the Mac
        }
        .refreshable { await refresh() }
        .overlay(alignment: .top) { refreshBanner }
        .animation(.default, value: filter)
        .animation(.default, value: channelFilter)
        .animation(.default, value: favorites.sortedIDs)
        .sensoryFeedback(.success, trigger: isNewTop3) { _, new in new }
    }

    /// The cards to show for a chip, in Tonight's order: Planned, Top 10, Use It Up, Your Food Lab and
    /// the other favorites (most viewed first, Your Food Lab mixed in), then the rest of your channels.
    private func groups(_ videos: [FeedVideo], filter: TonightFilter) -> [FeedGroup] {
        let all = allGroups(videos, filter: filter)
        guard let channelFilter else { return all }
        // One channel picked in the list: only its cards (Top 10 cards keep their pick numbers).
        return all.compactMap { group in
            var group = group
            group.items = group.items.filter { $0.video.channel.id == channelFilter }
            return group.items.isEmpty && group.title != nil ? nil : group
        }
    }

    private func allGroups(_ videos: [FeedVideo], filter: TonightFilter) -> [FeedGroup] {
        let isTop = { (v: FeedVideo) in v.channel.id == FavoritesStore.topChannelID }
        let top3 = picks.filter { $0.pickGroup != "favorite" }
        let favoritePicks = picks.filter { $0.pickGroup == "favorite" }
        // Grouped here as well as on the server, so starring a channel moves it up instantly.
        // Favorites (Your Food Lab included) by views, most first, so the channels mix (owner's ask, 2026-12-22);
        // Your Food Lab stays first in the Top 10 and in Search, not here.
        let favoriteVideos = unique(favoritePicks + videos.filter { isTop($0) || favorites.contains($0.channel.id) })
            .enumerated()
            .sorted { a, b in
                let va = a.element.views ?? -1, vb = b.element.views ?? -1
                return va != vb ? va > vb : a.offset < b.offset
            }
            .map(\.element)
        let otherVideos = videos.filter { !isTop($0) && !favorites.contains($0.channel.id) }
        let ordered = unique(top3 + favoriteVideos + otherVideos)
        let plain = { (list: [FeedVideo]) in list.map { FeedItem(video: $0) } }
        let top3Items = top3.enumerated().map { i, v in
            FeedItem(video: v, badge: "Pick \(i + 1)", note: v.pickReason)
        }
        let useItUp = useItUpDishes(picks + videos).map { v, status in
            FeedItem(video: v, badge: "Use it up", badgeColor: Theme.chili,
                     note: "Uses your \(status.usesSoon.formatted(.list(type: .and)).lowercased())",
                     noteImage: "clock.badge.exclamationmark", noteColor: Theme.chili)
        }

        switch filter {
        case .all:
            // Each dish once: the first group it belongs to keeps it (the Top 10 always keep theirs).
            var seen = Set<String>()
            func keep(_ items: [FeedItem]) -> [FeedItem] { items.filter { seen.insert($0.id).inserted } }
            let planned = plannedTonight.map { FeedItem(video: $0, badge: "Planned") }
            seen.formUnion(top3.map(\.id))
            let groups = [
                FeedGroup(title: "Planned for Tonight", items: planned),
                FeedGroup(title: "Tonight's Top 10", items: top3Items),
                FeedGroup(title: "Use It Up", color: Theme.chili, items: keep(useItUp)),
                FeedGroup(title: "From Your Favorites", items: keep(plain(favoriteVideos))),
                FeedGroup(title: favoriteVideos.isEmpty && top3.isEmpty ? "Your Channels" : "More From Your Channels",
                          items: keep(plain(otherVideos))),
            ]
            return groups.filter { !$0.items.isEmpty }
        case .top3:
            return [FeedGroup(items: top3Items)]
        case .foodLab:
            return [FeedGroup(items: plain(ordered.filter(isTop)))]
        case .favorites:
            return [FeedGroup(items: plain(favoriteVideos))]
        case .quick:
            return [FeedGroup(items: plain(ordered.filter { ($0.recipe?.totalMinutes ?? .max) <= 30 }))]
        case .useItUp:
            return [FeedGroup(items: useItUp)]
        case .have:
            // Every dish with a recipe, fewest missing ingredients first.
            let stock = stock
            guard !stock.isEmpty else { return [FeedGroup(items: [])] }
            let ranked = ordered
                .compactMap { v -> (FeedVideo, KitchenStock.Status)? in
                    guard let status = stock.status(of: v.recipe) else { return nil }
                    return (v, status)
                }
                .sorted { a, b in
                    a.1.missingCount != b.1.missingCount ? a.1.missingCount < b.1.missingCount
                        : Double(a.1.have) / Double(a.1.total) > Double(b.1.have) / Double(b.1.total)
                }
            return [FeedGroup(items: ranked.map { v, status in
                let more = status.missing.count > 4 ? "…" : ""
                return FeedItem(
                    video: v,
                    note: status.missing.isEmpty ? "You have everything"
                        : "Missing \(status.missing.prefix(4).formatted(.list(type: .and)))\(more)",
                    noteImage: status.missing.isEmpty ? "checkmark.seal.fill" : "basket",
                    noteColor: status.missingCount <= 2 ? Theme.herb : .secondary
                )
            })]
        }
    }

    /// Long-press (iPhone) or right-click (Mac) menu on a card.
    @ViewBuilder
    private func cardMenu(_ video: FeedVideo) -> some View {
        let isFavorite = favorites.contains(video.channel.id)
        let name = video.channel.title ?? "this channel"
        Button(isFavorite ? "Remove \(name) from Favorites" : "Add \(name) to Favorites",
               systemImage: isFavorite ? "star.slash" : "star") {
            withAnimation { favorites.toggle(video.channel.id) }
        }
        // Plan it for any of the next 7 days, the same days as This Week (owner's ask, 2026-12-22).
        let plannedDay = context.kept(video.id)?.plannedFor
        Menu {
            ForEach(0..<7, id: \.self) { offset in
                let day = Calendar.current.date(byAdding: .day, value: offset, to: Calendar.current.startOfDay(for: .now)) ?? .now
                Button {
                    plan(video, on: day)
                } label: {
                    if let plannedDay, Calendar.current.isDate(plannedDay, inSameDayAs: day) {
                        Label(Self.dayTitle(offset, day), systemImage: "checkmark")
                    } else {
                        Text(Self.dayTitle(offset, day))
                    }
                }
            }
            if plannedDay != nil {
                Divider()
                Button("Remove From Plan", systemImage: "calendar.badge.minus", role: .destructive) { unplan(video) }
            }
        } label: {
            Label(plannedDay.map { "Planned · \(Self.plannedTitle($0))" } ?? "Plan For…",
                  systemImage: plannedDay == nil ? "calendar.badge.plus" : "calendar.badge.checkmark")
        }
        if let recipe = video.recipe, !recipe.ingredients.isEmpty {
            Button("Add Ingredients to List", systemImage: "cart.badge.plus") { addingToList = video }
        }
    }

    /// "Tonight", "Tomorrow", then the weekday ("Friday").
    static func dayTitle(_ offset: Int, _ day: Date) -> String {
        switch offset {
        case 0: "Tonight"
        case 1: "Tomorrow"
        default: day.formatted(.dateTime.weekday(.wide))
        }
    }

    /// The planned day as the menu shows it ("Tonight", "Tomorrow", "Friday", or a date further out).
    static func plannedTitle(_ day: Date) -> String {
        let today = Calendar.current.startOfDay(for: .now)
        let offset = Calendar.current.dateComponents([.day], from: today, to: Calendar.current.startOfDay(for: day)).day ?? 0
        return (0..<7).contains(offset) ? dayTitle(offset, day) : day.formatted(.dateTime.month(.abbreviated).day())
    }

    private func plan(_ video: FeedVideo, on day: Date) {
        withAnimation {
            let kept = context.keptOrNew(video)
            kept.update(from: video)
            kept.plannedFor = day
            kept.plannedMeal = nil // dinner
        }
    }

    private func unplan(_ video: FeedVideo) {
        withAnimation {
            guard let kept = context.kept(video.id) else { return }
            kept.plannedFor = nil
            if kept.isUnused { context.delete(kept) }
        }
    }

    /// "Checking your channels…", then "2 new videos" / "Up to date" for a few seconds.
    @ViewBuilder
    private var refreshBanner: some View {
        if refreshing || refreshNote != nil {
            HStack(spacing: 8) {
                if refreshing {
                    ProgressView().controlSize(.small)
                    Text("Checking your channels…")
                } else if let refreshNote {
                    Text(refreshNote)
                }
            }
            .font(.subheadline.weight(.semibold))
            .padding(.horizontal, 14)
            .padding(.vertical, 8)
            .glassEffect(.regular, in: .capsule)
            .padding(.top, 8)
            .transition(.move(edge: .top).combined(with: .opacity))
            .accessibilityAddTraits(.updatesFrequently)
        }
    }

    private var shownIDs: [String] {
        if case .loaded(let videos) = phase { (picks + videos).map(\.id) } else { [] }
    }

    /// The Refresh button and pull to refresh: asks the server to check the channels again now,
    /// then says what changed, since an unchanged list otherwise looks like nothing happened.
    private func refresh() async {
        guard !refreshing else { return }
        let before = Set(shownIDs)
        withAnimation { refreshNote = nil; refreshing = true }
        let ok = await load(fresh: true)
        let added = shownIDs.filter { !before.contains($0) }.count
        let note = !ok ? "Couldn't refresh. Check your connection."
            : added == 0 ? "Up to date · no new videos"
            : added == 1 ? "1 new video" : "\(added) new videos"
        withAnimation { refreshing = false; refreshNote = note }
        try? await Task.sleep(for: .seconds(3))
        if refreshNote == note { withAnimation { refreshNote = nil } }
    }

    private var isLoading: Bool {
        if case .loading = phase { true } else { false }
    }

    /// The owner's MacBook: a warning bar when a daily total passes 80% (other devices are refused once, then skipped).
    private func checkUsage() async {
        guard HouseholdStore.shared.household?.isAdmin == true, !usageDenied else { return }
        do {
            let warnings = try await api.ownerUsage().warnings
            withAnimation { usageWarnings = warnings }
        } catch let e as APIError {
            if case .server = e { usageDenied = true }
        } catch {}
    }

    /// False when the server couldn't be reached (the last good list stays on screen).
    @discardableResult
    private func load(fresh: Bool = false) async -> Bool {
        var previous = phase
        let favoriteIDs = favorites.sortedIDs
        let key = reloadKey
        if case .loaded = previous {
        } else if let saved = TonightCache.load() {
            // Offline first: the last list shows at once while the new one loads, and stays without a connection.
            warnings = saved.warnings
            picks = saved.picks
            phase = .loaded(saved.results)
            listFrom = saved.savedAt
            previous = phase
        } else {
            phase = .loading
        }
        do {
            // Earlier days' picks and anything cooked in the last two weeks stay out of the Top 10.
            let avoid = currentAvoid
            loadedAvoid = avoid
            let response = try await api.tonight(
                limit: 150,
                topChannel: FavoritesStore.topChannelID,
                favorites: favoriteIDs,
                avoid: avoid,
                preferences: prefs.queryItems,
                morePicks: 9,
                fresh: fresh,
                picks: 10
            )
            warnings = response.warnings
            picks = response.picks ?? []
            // Only the Top 10 count as "shown" (the extra favorites' cards may never be swiped to).
            history.record(picks.filter { $0.pickGroup != "favorite" }.map(\.id))
            let top3Signature = picks.filter { $0.pickGroup != "favorite" }.map(\.id).joined(separator: ",")
            if !top3Signature.isEmpty, top3Signature != lastSeenTop3 {
                isNewTop3 = !lastSeenTop3.isEmpty // not on the very first launch
                lastSeenTop3 = top3Signature
            }
            phase = .loaded(response.results)
            loadedKey = key
            loadedAt = .now
            listFrom = .now
            withAnimation { offlineSince = nil }
            TonightCache.save(picks: picks, results: response.results, warnings: response.warnings)
            DishIndex.save(picks + response.results)
            if channelInfos.isEmpty || fresh, let infos = try? await api.channels() { channelInfos = infos }
            if suggestions.isEmpty || fresh, let found = try? await api.suggestedChannels() { suggestions = found }
            await WidgetBridge.saveTonight(picks.first)
            await checkUsage()
            return true
        } catch let error where error.isCancellation {
            phase = previous
            return false
        } catch {
            // Keep showing the last good list (this session's, or the saved one) if the server can't be reached.
            if case .loaded = previous {
                phase = previous
                withAnimation { offlineSince = listFrom ?? .now }
            } else {
                phase = .failed(error.localizedDescription)
            }
            return false
        }
    }
}

#Preview("Loaded") {
    TonightView(api: APIClient(), initialPhase: .loaded(FeedVideo.samples))
        .environment(FavoritesStore())
        .environment(PreferencesStore())
        .modelContainer(for: KeptRecipe.self, inMemory: true)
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

/// Tonight's last list, saved on this device (Application Support) after every load, so Tonight opens with it
/// straight away and still works without a connection. Thumbnails come from the image cache (FooooodApp).
enum TonightCache {
    struct Snapshot: Codable {
        let savedAt: Date
        let picks: [FeedVideo]
        let results: [FeedVideo]
        let warnings: [String]
    }

    private static var url: URL? {
        try? FileManager.default
            .url(for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: true)
            .appending(path: "tonight-cache.json")
    }

    static func load() -> Snapshot? {
        guard let url, let data = try? Data(contentsOf: url) else { return nil }
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .iso8601
        return try? decoder.decode(Snapshot.self, from: data)
    }

    static func save(picks: [FeedVideo], results: [FeedVideo], warnings: [String]) {
        guard let url else { return }
        let encoder = JSONEncoder()
        encoder.dateEncodingStrategy = .iso8601
        guard let data = try? encoder.encode(Snapshot(savedAt: .now, picks: picks, results: results, warnings: warnings)) else { return }
        try? data.write(to: url, options: .atomic)
    }
}
