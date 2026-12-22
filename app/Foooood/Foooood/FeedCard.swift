//
//  FeedCard.swift
//  Foooood
//
//  Tonight's YouTube-style feed: big video cards, channel badges and the filter chips.
//

import SwiftUI

/// What Tonight's chips can show.
enum TonightFilter: String, CaseIterable, Identifiable {
    case all = "All"
    case top3 = "Top 10"
    case foodLab = "Your Food Lab"
    case favorites = "Favorites"
    case quick = "Under 30 min"
    case useItUp = "Use It Up"
    case have = "Have It"

    var id: Self { self }

    /// The chip's words: the top channel's own name for its chip.
    var title: String {
        self == .foodLab ? (FavoritesStore.shared.topName ?? "Top Channel") : rawValue
    }

    var systemImage: String? {
        switch self {
        case .top3: "sparkles"
        case .favorites: "star"
        case .quick: "bolt"
        case .useItUp: "clock.badge.exclamationmark"
        case .have: "basket"
        default: nil
        }
    }
}

/// One card in the feed, with what to show on and under its picture.
struct FeedItem: Identifiable {
    let video: FeedVideo
    var badge: String? = nil
    var badgeColor: Color = Theme.saffron
    var note: String? = nil
    var noteImage: String = "sparkles"
    var noteColor: Color = .secondary
    var id: String { video.id }
}

/// A run of cards under one heading ("Tonight's Top 10", "From Your Favorites"…). No heading when a chip is picked.
struct FeedGroup: Identifiable {
    var title: String?
    var color: Color = Theme.saffron
    var items: [FeedItem]
    var id: String { title ?? "results" }
}

/// A video as a big card: the full-width picture with its length, then the channel badge,
/// the dish name and the basics underneath.
struct FeedCard: View {
    let item: FeedItem
    var have: KitchenStock.Status? = nil
    private var video: FeedVideo { item.video }
    private var favorites: FavoritesStore { .shared }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            ThumbnailView(url: video.thumbnailUrl, cornerRadius: 16)
                .overlay(alignment: .bottomTrailing) { duration }
                .overlay(alignment: .topLeading) { badge }
                .shadow(color: .black.opacity(0.12), radius: 8, y: 3)

            HStack(alignment: .top, spacing: 10) {
                ChannelAvatar(channel: video.channel)
                VStack(alignment: .leading, spacing: 3) {
                    Text(video.displayTitle)
                        .dishTitle(.headline)
                        .foregroundStyle(.primary)
                        .multilineTextAlignment(.leading)
                        #if os(macOS)
                        .lineLimit(2, reservesSpace: true)
                        #else
                        .lineLimit(2)
                        #endif
                    meta
                    if let note = item.note {
                        Label(note, systemImage: item.noteImage)
                            .font(.caption.weight(.medium))
                            .foregroundStyle(item.noteColor)
                            .lineLimit(2)
                    }
                }
                Spacer(minLength: 0)
            }
        }
        .contentShape(.rect)
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(.isButton)
    }

    @ViewBuilder
    private var duration: some View {
        if let seconds = video.durationSeconds {
            Text(FeedVideo.durationText(seconds))
                .font(.caption.weight(.semibold).monospacedDigit())
                .foregroundStyle(.white)
                .padding(.horizontal, 6)
                .padding(.vertical, 2)
                .background(.black.opacity(0.75), in: .rect(cornerRadius: 5))
                .padding(8)
                .accessibilityHidden(true)
        }
    }

    @ViewBuilder
    private var badge: some View {
        if let badge = item.badge {
            Text(badge)
                .font(.caption.weight(.bold))
                .foregroundStyle(.white)
                .padding(.horizontal, 9)
                .padding(.vertical, 4)
                .background(item.badgeColor, in: .capsule)
                .padding(10)
        }
    }

    /// "Your Food Lab ★ · 25 min · Have 4/9"
    private var meta: some View {
        let channel = video.channel.title ?? "YouTube"
        let star = favorites.contains(video.channel.id)
            ? Text(" \(Image(systemName: "star.fill"))").foregroundStyle(Theme.gold)
            : Text("")
        var parts: [String] = []
        if let minutes = video.recipe?.totalMinutes {
            parts.append("\(minutes) min")
        } else if let views = video.views {
            parts.append("\(views.formatted(.number.notation(.compactName))) views")
        }
        if video.recipe?.diet == "egg" { parts.append("Egg") }
        if video.recipe?.watchOnly == true { parts.append("Recipe in the video") }
        let rest = parts.isEmpty ? "" : " · " + parts.joined(separator: " · ")
        let haveText: Text
        if let have, have.have > 0 {
            haveText = Text(" · Have \(have.have)/\(have.total)").fontWeight(.semibold).foregroundStyle(Theme.herb)
        } else {
            haveText = Text("")
        }
        return Text("\(channel)\(star)\(rest)\(haveText)")
            .font(.subheadline)
            .foregroundStyle(.secondary)
            .lineLimit(1)
    }
}

/// A channel's round badge: its own YouTube picture, or its initials until that loads (or when there isn't one).
struct ChannelAvatar: View {
    let channel: FeedVideo.Channel
    /// A set size (the channel list); otherwise 34pt, growing with the text size.
    var fixedSize: CGFloat? = nil
    @ScaledMetric(relativeTo: .headline) private var scaledSize: CGFloat = 34
    private var size: CGFloat { fixedSize ?? scaledSize }

    private var color: Color {
        if channel.id == FavoritesStore.topChannelID { return Theme.saffron }
        let palette: [Color] = [Theme.herb, Theme.chili, Theme.gold, .teal, .indigo]
        let n = channel.id.unicodeScalars.reduce(0) { $0 + Int($1.value) }
        return palette[n % palette.count]
    }

    private var initials: String {
        let words = (channel.title ?? "?").split(separator: " ").prefix(2)
        return words.compactMap(\.first).map(String.init).joined().uppercased()
    }

    var body: some View {
        Circle()
            .fill(color.gradient)
            .frame(width: size, height: size)
            .overlay {
                Text(initials)
                    .font(.system(size: size * 0.4, weight: .bold, design: .rounded))
                    .foregroundStyle(.white)
                    .minimumScaleFactor(0.6)
            }
            .overlay {
                if let logo = channel.logoUrl {
                    AsyncImage(url: logo) { phase in
                        if let image = phase.image {
                            image.resizable().scaledToFill()
                        }
                    }
                    .frame(width: size, height: size)
                    .clipShape(.circle)
                }
            }
            .overlay { Circle().strokeBorder(.primary.opacity(0.08), lineWidth: 0.5) }
            .accessibilityHidden(true)
    }
}

/// The chips across the top of Tonight, scrolling sideways.
struct FilterChips: View {
    let filters: [TonightFilter]
    @Binding var selection: TonightFilter
    /// The page's side margin, so the chips scroll edge to edge but start in line with the cards.
    var margin: CGFloat
    /// The Channels button left of "All": the channel list (shown = highlighted). Nil hides the button.
    var channelsActive = false
    var onChannels: (() -> Void)? = nil

    var body: some View {
        ScrollView(.horizontal) {
            HStack(spacing: 8) {
                if let onChannels {
                    Button(action: onChannels) {
                        HStack(spacing: 5) {
                            Image(systemName: "sidebar.left").imageScale(.small)
                            Text("Channels")
                        }
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(channelsActive ? Theme.saffron : Color.primary)
                        .padding(.horizontal, 14)
                        .padding(.vertical, 8)
                        .background(channelsActive ? Theme.saffron.opacity(0.16) : Color.primary.opacity(0.07), in: .capsule)
                        .overlay { Capsule().strokeBorder(channelsActive ? Theme.saffron.opacity(0.5) : .clear, lineWidth: 1) }
                        .contentShape(.capsule)
                    }
                    .buttonStyle(.plain)
                    #if os(macOS)
                    .keyboardShortcut("s", modifiers: [.command, .control])
                    .help(channelsActive ? "Hide the channel list (⌃⌘S)" : "Show the channel list (⌃⌘S)")
                    #endif
                    .accessibilityLabel(channelsActive ? "Hide channels" : "Channels")
                    Divider().frame(height: 20)
                }
                ForEach(filters) { filter in
                    let selected = filter == selection
                    Button {
                        withAnimation(.snappy) { selection = filter }
                    } label: {
                        HStack(spacing: 5) {
                            if let symbol = filter.systemImage {
                                Image(systemName: symbol).imageScale(.small)
                            }
                            Text(filter.title)
                        }
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(selected ? Color.white : Color.primary)
                        .padding(.horizontal, 14)
                        .padding(.vertical, 8)
                        .background(selected ? AnyShapeStyle(Theme.saffron) : AnyShapeStyle(Color.primary.opacity(0.07)), in: .capsule)
                        .contentShape(.capsule)
                    }
                    .buttonStyle(.plain)
                    .accessibilityAddTraits(selected ? .isSelected : [])
                }
            }
        }
        .scrollIndicators(.hidden)
        .padding(.horizontal, -margin)
        .contentMargins(.horizontal, margin, for: .scrollContent)
    }
}

// MARK: - Tonight's channel list (a collapsible column on the Mac, a sheet on iPhone)

/// One channel in the list.
struct ChannelEntry: Identifiable, Hashable {
    let channel: FeedVideo.Channel
    /// Tonight's videos from this channel (Top 10 and list together).
    let count: Int
    let isTop: Bool
    let isFavorite: Bool
    /// Added from the suggestions: listed even with no videos yet (recipes still being read), and can be unsubscribed.
    var fromSuggestions = false
    var id: String { channel.id }
    var name: String { channel.title ?? "YouTube channel" }
}

struct ChannelSidebar: View {
    let entries: [ChannelEntry]
    /// The picked channel's id; nil shows every channel.
    @Binding var selection: String?
    /// Big vegetarian-friendly channels not followed yet, each with a Subscribe button.
    var suggestions: [SuggestedChannel] = []
    /// Suggestions being subscribed to right now (button shows a spinner).
    var subscribing: Set<String> = []
    /// Subscribe to a channel (its id and name), from the suggestions or from a search.
    var onSubscribe: (String, String) -> Void = { _, _ in }
    var onUnsubscribe: (ChannelEntry) -> Void = { _ in }
    /// The search bar's YouTube lookup ("@handle" or a name).
    var find: ((String) async throws -> FindChannelsResponse)? = nil
    /// Channels already yours, so search results say Subscribed.
    var subscribedIDs: Set<String> = []
    /// iPhone sheet: close after picking.
    var onPick: () -> Void = {}
    private var favorites: FavoritesStore { .shared }

    init(entries: [ChannelEntry], selection: Binding<String?>, suggestions: [SuggestedChannel] = [],
         subscribing: Set<String> = [], onSubscribe: @escaping (String, String) -> Void = { _, _ in },
         onUnsubscribe: @escaping (ChannelEntry) -> Void = { _ in },
         find: ((String) async throws -> FindChannelsResponse)? = nil, subscribedIDs: Set<String> = [],
         onPick: @escaping () -> Void = {}) {
        self.entries = entries
        _selection = selection
        self.suggestions = suggestions
        self.subscribing = subscribing
        self.onSubscribe = onSubscribe
        self.onUnsubscribe = onUnsubscribe
        self.find = find
        self.subscribedIDs = subscribedIDs
        self.onPick = onPick
    }

    @State private var query = ""
    @State private var results: [FoundChannel] = []
    @State private var searchedFor = ""
    @State private var searching = false
    @State private var searchNote: String?

    private var total: Int { entries.reduce(0) { $0 + $1.count } }

    private var typed: String { query.trimmingCharacters(in: .whitespaces) }

    var body: some View {
        List {
            if find != nil {
                Section { searchField }
            }
            if !typed.isEmpty {
                searchSections
            } else {
                browseSections
            }
        }
        #if os(macOS)
        .listStyle(.sidebar)
        #else
        .listStyle(.insetGrouped)
        #endif
        .scrollContentBackground(.hidden)
        .onChange(of: typed) { _, new in
            if new.lowercased() != searchedFor.lowercased() { searchNote = nil }
        }
    }

    // MARK: Search

    private var searchField: some View {
        HStack(spacing: 8) {
            Image(systemName: "magnifyingglass").foregroundStyle(.secondary)
            TextField("Find a channel, or @handle", text: $query)
                .textFieldStyle(.plain)
                .autocorrectionDisabled()
                #if os(iOS)
                .textInputAutocapitalization(.never)
                .submitLabel(.search)
                #endif
                .onSubmit { Task { await runSearch() } }
            if !query.isEmpty {
                Button("Clear", systemImage: "xmark.circle.fill") {
                    query = ""
                    results = []
                    searchedFor = ""
                }
                .labelStyle(.iconOnly)
                .buttonStyle(.plain)
                .foregroundStyle(.secondary)
            }
        }
    }

    /// While typing: your channels and suggestions that match (autocomplete, no YouTube use), then a YouTube
    /// search on Return, and its results with Subscribe buttons.
    @ViewBuilder
    private var searchSections: some View {
        let mine = entries.filter { Autocomplete.matches(typed, $0.name) }
        let suggested = suggestions.filter { Autocomplete.matches(typed, $0.name) }
        if !mine.isEmpty {
            Section("Your Channels") {
                ForEach(mine) { entry in channelRow(entry) }
            }
        }
        if !suggested.isEmpty {
            Section("Suggested") {
                ForEach(suggested) { suggestionRow($0) }
            }
        }
        Section {
            if searching {
                HStack(spacing: 8) {
                    ProgressView().controlSize(.small)
                    Text(typed.hasPrefix("@") ? "Looking up \(typed)…" : "Searching YouTube…").foregroundStyle(.secondary)
                }
            } else if searchedFor.lowercased() != typed.lowercased() {
                Button {
                    Task { await runSearch() }
                } label: {
                    Label(typed.hasPrefix("@") ? "Look up \(typed) on YouTube" : "Search YouTube for “\(typed)”",
                          systemImage: "magnifyingglass")
                }
                .disabled(typed.count < 2)
            }
            if let searchNote {
                Text(searchNote).font(.footnote).foregroundStyle(.secondary)
            }
        } footer: {
            if !typed.hasPrefix("@") && searchedFor.lowercased() != typed.lowercased() {
                Text("Return searches YouTube (20 channel searches a day). An @handle looks one channel up and doesn't count.")
            }
        }
        if !results.isEmpty && searchedFor.lowercased() == typed.lowercased() {
            Section("From YouTube") {
                ForEach(results) { foundRow($0) }
            }
        }
    }

    private func runSearch() async {
        let q = typed
        guard q.count >= 2, let find, !searching else { return }
        searching = true
        searchNote = nil
        defer { searching = false }
        do {
            let response = try await find(q)
            results = response.channels
            searchedFor = q
            if response.channels.isEmpty {
                searchNote = q.hasPrefix("@") ? "No channel has that handle." : "No channels found."
            } else if response.source == "search" {
                searchNote = "\(response.searchesLeft) channel searches left today."
            }
        } catch {
            results = []
            searchNote = error.localizedDescription
        }
    }

    /// A channel from the search: picture, name, handle and size, and Subscribe (or Subscribed).
    private func foundRow(_ c: FoundChannel) -> some View {
        HStack(spacing: 10) {
            ChannelAvatar(channel: c.asChannel, fixedSize: 30)
            VStack(alignment: .leading, spacing: 1) {
                Text(c.name).lineLimit(1)
                if !c.statsLine.isEmpty {
                    Text(c.statsLine).font(.caption).foregroundStyle(.secondary).lineLimit(1)
                }
            }
            Spacer(minLength: 4)
            if c.subscribed || subscribedIDs.contains(c.id) {
                Label("Subscribed", systemImage: "checkmark")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(Theme.herb)
            } else if subscribing.contains(c.id) {
                ProgressView().controlSize(.small)
            } else {
                Button("Subscribe") { onSubscribe(c.id, c.name) }
                    .buttonStyle(.borderedProminent)
                    .tint(Theme.saffron)
                    .controlSize(.small)
                    .help("Add \(c.name) to Tonight and fetch its videos")
            }
        }
        .padding(.vertical, 3)
        .accessibilityElement(children: .combine)
    }

    // MARK: Browse

    @ViewBuilder
    private var browseSections: some View {
            Section {
                row(id: nil, title: "All Channels", count: total) {
                    Image(systemName: "square.grid.2x2.fill")
                        .font(.system(size: 15, weight: .semibold))
                        .foregroundStyle(.white)
                        .frame(width: 30, height: 30)
                        .background(Theme.saffron.gradient, in: .circle)
                }
            }
            let favs = entries.filter { $0.isTop || $0.isFavorite }
            let others = entries.filter { !$0.isTop && !$0.isFavorite }
            if !favs.isEmpty {
                Section("Favorites") {
                    ForEach(favs) { entry in channelRow(entry) }
                }
            }
            if !others.isEmpty {
                Section("Your Channels") {
                    ForEach(others) { entry in channelRow(entry) }
                }
            }
            let indian = suggestions.filter { $0.region == "indian" }
            let international = suggestions.filter { $0.region != "indian" }
            if !indian.isEmpty {
                Section("Suggested · Indian") {
                    ForEach(indian) { suggestionRow($0) }
                }
            }
            if !international.isEmpty {
                Section("Suggested · International") {
                    ForEach(international) { suggestionRow($0) }
                }
            }
    }

    /// A suggestion: picture, name, size, and Subscribe (a spinner while it's being added).
    private func suggestionRow(_ s: SuggestedChannel) -> some View {
        HStack(spacing: 10) {
            ChannelAvatar(channel: s.asChannel, fixedSize: 30)
            VStack(alignment: .leading, spacing: 1) {
                Text(s.name).lineLimit(1)
                if !s.statsLine.isEmpty {
                    Text(s.statsLine)
                        .font(.caption)
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                }
            }
            Spacer(minLength: 4)
            if subscribing.contains(s.id) {
                ProgressView().controlSize(.small)
            } else {
                Button("Subscribe") { onSubscribe(s.id, s.name) }
                    .buttonStyle(.borderedProminent)
                    .tint(Theme.saffron)
                    .controlSize(.small)
                    .help("Add \(s.name) to Tonight and fetch its videos")
            }
        }
        .padding(.vertical, 3)
        .accessibilityElement(children: .combine)
    }

    private func channelRow(_ entry: ChannelEntry) -> some View {
        row(id: entry.id, title: entry.name, count: entry.count) {
            ChannelAvatar(channel: entry.channel, fixedSize: 30)
        }
        .contextMenu {
            let isFavorite = favorites.contains(entry.id)
            Button(isFavorite ? "Remove from Favorites" : "Add to Favorites", systemImage: isFavorite ? "star.slash" : "star") {
                withAnimation { favorites.toggle(entry.id) }
            }
            if entry.isTop {
                Button("Stop Being Top Channel", systemImage: "crown") { withAnimation { favorites.setTop(nil, name: nil) } }
            } else {
                Button("Make Top Channel", systemImage: "crown") { withAnimation { favorites.setTop(entry.id, name: entry.name) } }
            }
            // In a household any of your channels can go; before households, only ones added from the suggestions.
            if entry.fromSuggestions || HouseholdStore.shared.household != nil {
                Divider()
                Button("Unsubscribe", systemImage: "minus.circle", role: .destructive) { onUnsubscribe(entry) }
            }
        }
    }

    private func row(id: String?, title: String, count: Int, @ViewBuilder icon: () -> some View) -> some View {
        let selected = selection == id
        return Button {
            withAnimation(.snappy) { selection = id }
            onPick()
        } label: {
            HStack(spacing: 10) {
                icon()
                Text(title)
                    .font(.body.weight(selected ? .semibold : .regular))
                    .foregroundStyle(count == 0 && id != nil ? .secondary : .primary)
                    .lineLimit(1)
                if let id, id == FavoritesStore.topChannelID {
                    Image(systemName: "crown.fill")
                        .font(.caption2)
                        .foregroundStyle(Theme.saffron)
                        .accessibilityLabel("Your top channel")
                }
                Spacer(minLength: 4)
                Text("\(count)")
                    .font(.caption.weight(.semibold).monospacedDigit())
                    .foregroundStyle(selected ? Theme.saffron : .secondary)
            }
            .padding(.vertical, 3)
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .listRowBackground(selected ? Theme.saffron.opacity(0.16) : Color.clear)
        .accessibilityAddTraits(selected ? .isSelected : [])
        .accessibilityValue("\(count) videos")
    }
}

/// Shown above the feed while one channel is picked: whose videos these are, and a way back to all.
struct ChannelFilterBar: View {
    let entry: ChannelEntry
    let onClear: () -> Void

    var body: some View {
        HStack(spacing: 10) {
            ChannelAvatar(channel: entry.channel)
            VStack(alignment: .leading, spacing: 1) {
                Text(entry.name).font(.headline)
                Text(entry.count == 1 ? "1 video tonight" : "\(entry.count) videos tonight")
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
            Spacer(minLength: 8)
            Button("All Channels", systemImage: "xmark.circle.fill", action: onClear)
                .buttonStyle(.bordered)
                .controlSize(.small)
        }
    }
}

#Preview("Card") {
    var video = FeedVideo.samples[0]
    video.pickReason = "From Your Food Lab · 2.1× its usual views"
    return FeedCard(item: FeedItem(video: video, badge: "Pick 1", note: video.pickReason))
        .padding()
        .frame(width: 380)
}

#Preview("Card · largest text") {
    FeedCard(item: FeedItem(video: FeedVideo.samples[1]))
        .padding()
        .dynamicTypeSize(.accessibility3)
}
