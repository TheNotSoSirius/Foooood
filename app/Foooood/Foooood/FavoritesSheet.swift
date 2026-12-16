//
//  FavoritesSheet.swift
//  Foooood
//
//  Pick favorite channels. Their videos always sit at the top of Tonight.
//

import SwiftUI

struct FavoritesSheet: View {
    let api: APIClient
    @Environment(FavoritesStore.self) private var favorites
    @Environment(\.dismiss) private var dismiss
    @State private var phase: LoadPhase<[ChannelInfo]>

    init(api: APIClient, initialPhase: LoadPhase<[ChannelInfo]> = .idle) {
        self.api = api
        _phase = State(initialValue: initialPhase)
    }

    var body: some View {
        NavigationStack {
            content
                .navigationTitle("Favorites")
                #if os(iOS)
                .navigationBarTitleDisplayMode(.inline)
                #endif
                .toolbar {
                    ToolbarItem(placement: .confirmationAction) {
                        Button("Done") { dismiss() }
                    }
                }
        }
        #if os(macOS)
        .frame(minWidth: 380, minHeight: 480)
        #endif
        .presentationDetents([.medium, .large])
        .task {
            if case .idle = phase { await load() }
        }
    }

    @ViewBuilder
    private var content: some View {
        switch phase {
        case .idle, .loading:
            ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity)
        case .failed(let message):
            ContentUnavailableView {
                Label("Couldn't Load Channels", systemImage: "wifi.exclamationmark")
            } description: {
                Text(message)
            } actions: {
                Button("Try Again") { Task { await load() } }
                    .buttonStyle(.borderedProminent)
            }
        case .loaded(let channels):
            // Order is fixed while the sheet is open, so rows don't jump around as you tap.
            List {
                Section {
                    ForEach(channels) { channel in
                        row(channel)
                    }
                } footer: {
                    Text("Videos from starred channels always appear first in Tonight. Favorites are saved on this device.")
                }
            }
        }
    }

    private func row(_ channel: ChannelInfo) -> some View {
        let isFavorite = favorites.contains(channel.id)
        return Button {
            favorites.toggle(channel.id)
        } label: {
            HStack {
                VStack(alignment: .leading, spacing: 2) {
                    Text(channel.name)
                        .foregroundStyle(.primary)
                    if let subs = channel.subscriberCount {
                        Text("\(subs.formatted(.number.notation(.compactName))) subscribers")
                            .font(.caption)
                            .foregroundStyle(.secondary)
                    }
                }
                Spacer()
                Image(systemName: isFavorite ? "star.fill" : "star")
                    .foregroundStyle(isFavorite ? .yellow : .secondary)
                    .font(.title3)
                    .contentTransition(.symbolEffect(.replace))
            }
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(isFavorite ? .isSelected : [])
        .accessibilityHint(isFavorite ? "Removes from Favorites" : "Adds to Favorites")
        .sensoryFeedback(.selection, trigger: isFavorite)
    }

    private func load() async {
        phase = .loading
        do {
            let channels = try await api.channels()
            let favs = favorites
            phase = .loaded(channels.sorted {
                let a = favs.contains($0.id), b = favs.contains($1.id)
                return a != b ? a : $0.name.localizedCaseInsensitiveCompare($1.name) == .orderedAscending
            })
        } catch let error where error.isCancellation {
            phase = .idle
        } catch {
            phase = .failed(error.localizedDescription)
        }
    }
}

#Preview {
    FavoritesSheet(
        api: APIClient(),
        initialPhase: .loaded([
            ChannelInfo(id: "UCe2JAC5FUfbxLCfAvBWmNJA", name: "Your Food Lab", subscriberCount: 7_450_000, approved: 1, enabled: 1),
            ChannelInfo(id: "UCgoxyzvouZM-tCgsYzrYtyg", name: "NishaMadhulika", subscriberCount: 15_200_000, approved: 1, enabled: 1),
        ])
    )
    .environment(FavoritesStore())
}
