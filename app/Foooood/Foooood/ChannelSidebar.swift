//
//  ChannelSidebar.swift
//  Foooood
//
//  Tonight's channel list: every approved channel with its picture and how many of tonight's videos it has.
//  Picking one shows only that channel's videos. A collapsible side column on the Mac, a sheet on iPhone.
//

import SwiftUI

/// One channel in the list.
struct ChannelEntry: Identifiable, Hashable {
    let channel: FeedVideo.Channel
    /// Tonight's videos from this channel (Top 10 and list together).
    let count: Int
    let isTop: Bool
    let isFavorite: Bool
    var id: String { channel.id }
    var name: String { channel.title ?? "YouTube channel" }
}

struct ChannelSidebar: View {
    let entries: [ChannelEntry]
    /// The picked channel's id; nil shows every channel.
    @Binding var selection: String?
    /// iPhone sheet: close after picking.
    var onPick: () -> Void = {}
    private var favorites: FavoritesStore { .shared }

    private var total: Int { entries.reduce(0) { $0 + $1.count } }

    var body: some View {
        List {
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
        }
        #if os(macOS)
        .listStyle(.sidebar)
        #else
        .listStyle(.insetGrouped)
        #endif
        .scrollContentBackground(.hidden)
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
                if id == FavoritesStore.topChannelID {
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
