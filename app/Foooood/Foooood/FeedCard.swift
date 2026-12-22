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

    var body: some View {
        ScrollView(.horizontal) {
            HStack(spacing: 8) {
                ForEach(filters) { filter in
                    let selected = filter == selection
                    Button {
                        withAnimation(.snappy) { selection = filter }
                    } label: {
                        HStack(spacing: 5) {
                            if let symbol = filter.systemImage {
                                Image(systemName: symbol).imageScale(.small)
                            }
                            Text(filter.rawValue)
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
