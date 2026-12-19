//
//  VideoRow.swift
//  Foooood
//
//  One video in a list: thumbnail with length, title, channel, views and age.
//  Tapping it opens the video in YouTube.
//

import SwiftUI

struct VideoRow: View {
    let video: FeedVideo
    @Environment(FavoritesStore.self) private var favorites
    @Environment(\.dynamicTypeSize) private var typeSize
    @ScaledMetric(relativeTo: .body) private var thumbWidth: CGFloat = 128

    var body: some View {
        // At accessibility text sizes the thumbnail moves above the text so nothing gets squeezed.
        let layout = typeSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: 8))
            : AnyLayout(HStackLayout(alignment: .top, spacing: 12))
        layout {
            thumbnail
            details
        }
        .padding(.vertical, 4)
        .contentShape(.rect)
        .accessibilityElement(children: .combine)
    }

    private var thumbnail: some View {
        ThumbnailView(url: video.thumbnailUrl, cornerRadius: 8)
            .frame(width: typeSize.isAccessibilitySize ? nil : thumbWidth)
            .frame(maxWidth: typeSize.isAccessibilitySize ? 480 : nil, alignment: .leading)
            .overlay(alignment: .bottomTrailing) {
            if let seconds = video.durationSeconds {
                Text(FeedVideo.durationText(seconds))
                    .font(.caption2.weight(.semibold).monospacedDigit())
                    .foregroundStyle(.white)
                    .padding(.horizontal, 4)
                    .padding(.vertical, 1)
                    .background(.black.opacity(0.75), in: .rect(cornerRadius: 4))
                    .padding(4)
            }
        }
        .accessibilityHidden(true)
    }

    private var details: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(video.displayTitle)
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(.primary)
                .lineLimit(typeSize.isAccessibilitySize ? nil : 3)
                .multilineTextAlignment(.leading)

            HStack(spacing: 4) {
                Text(video.channel.title ?? "YouTube")
                if favorites.contains(video.channel.id) {
                    Image(systemName: "star.fill")
                        .foregroundStyle(Theme.gold)
                        .accessibilityLabel("Favorite channel")
                } else if video.channel.approved {
                    Image(systemName: "checkmark.seal.fill")
                        .foregroundStyle(.tint)
                        .accessibilityLabel("One of your channels")
                }
            }
            .font(.caption)
            .foregroundStyle(.secondary)

            Text(metaLine)
                .font(.caption)
                .foregroundStyle(.secondary)

            if video.recipe?.watchOnly == true {
                Label("Recipe in the video", systemImage: "play.circle")
                    .font(.caption.weight(.medium))
                    .foregroundStyle(Theme.saffron)
            } else if video.recipe?.diet == "egg" {
                Label("Contains egg", systemImage: "oval.portrait")
                    .font(.caption.weight(.medium))
                    .foregroundStyle(.secondary)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    /// With a recipe: time · region. Without: views · age.
    private var metaLine: String {
        var parts: [String] = []
        if let recipe = video.recipe {
            if let minutes = recipe.totalMinutes { parts.append("\(minutes) min") }
            if let region = recipe.region { parts.append(region) }
        }
        if parts.isEmpty, let views = video.views {
            parts.append("\(views.formatted(.number.notation(.compactName))) views")
        }
        parts.append(video.publishedAt.formatted(.relative(presentation: .named)))
        return parts.joined(separator: " · ")
    }
}

/// A video thumbnail that always keeps a 16:9 box at any size. The image is cropped to fill the box
/// (which also trims the black bars YouTube adds to 4:3 thumbnails), so it can never stretch the layout.
struct ThumbnailView: View {
    let url: URL?
    var cornerRadius: CGFloat = 8

    var body: some View {
        Rectangle()
            .fill(.quaternary)
            .aspectRatio(16 / 9, contentMode: .fit)
            .overlay {
                AsyncImage(url: url) { phase in
                    if let image = phase.image {
                        image.resizable().scaledToFill()
                    } else {
                        Image(systemName: "play.rectangle")
                            .font(.title2)
                            .foregroundStyle(.secondary)
                    }
                }
            }
            .clipShape(.rect(cornerRadius: cornerRadius))
    }
}

/// Swipe (iPhone) and right-click / long-press actions to favorite a video's channel.
struct FavoriteChannelActions: ViewModifier {
    let video: FeedVideo
    @Environment(FavoritesStore.self) private var favorites

    func body(content: Content) -> some View {
        let isFavorite = favorites.contains(video.channel.id)
        let name = video.channel.title ?? "this channel"
        let title = isFavorite ? "Remove \(name) from Favorites" : "Add \(name) to Favorites"
        let button = Button(title, systemImage: isFavorite ? "star.slash" : "star") {
            withAnimation { favorites.toggle(video.channel.id) }
        }
        return content
            .swipeActions(edge: .leading) { button.tint(Theme.gold) }
            .contextMenu { button }
    }
}

extension View {
    func favoriteChannelActions(for video: FeedVideo) -> some View {
        modifier(FavoriteChannelActions(video: video))
    }
}

#Preview("Rows") {
    List(FeedVideo.samples) { VideoRow(video: $0) }
        .environment(FavoritesStore())
}

#Preview("Rows · largest text") {
    List(FeedVideo.samples) { VideoRow(video: $0) }
        .dynamicTypeSize(.accessibility5)
        .environment(FavoritesStore())
}
