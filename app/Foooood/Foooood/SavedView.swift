//
//  SavedView.swift
//  Foooood
//
//  Recipes the owner saved, and the ones they've cooked (newest first).
//

import SwiftData
import SwiftUI

struct SavedView: View {
    let api: APIClient
    @Environment(\.modelContext) private var context
    @Query(sort: \KeptRecipe.snapshotAt, order: .reverse) private var kept: [KeptRecipe]
    @State private var list: Which = .saved

    enum Which: String, CaseIterable, Identifiable {
        case saved = "Saved"
        case cooked = "Cooked"
        var id: Self { self }
    }

    private var saved: [KeptRecipe] {
        kept.filter(\.isSaved).sorted { ($0.savedAt ?? .distantPast) > ($1.savedAt ?? .distantPast) }
    }

    private var cooked: [KeptRecipe] {
        kept.filter { $0.lastCooked != nil }.sorted { ($0.lastCooked ?? .distantPast) > ($1.lastCooked ?? .distantPast) }
    }

    var body: some View {
        NavigationStack {
            content
                .navigationTitle(list.rawValue)
                .toolbar {
                    ToolbarItem(placement: .principal) {
                        Picker("List", selection: $list) {
                            ForEach(Which.allCases) { Text($0.rawValue).tag($0) }
                        }
                        .pickerStyle(.segmented)
                        .fixedSize()
                    }
                }
                .navigationDestination(for: KeptLink.self) { link in
                    RecipeView(video: link.video, api: api, refreshIfStale: link.stale)
                }
        }
    }

    @ViewBuilder
    private var content: some View {
        let items = list == .saved ? saved : cooked
        if items.isEmpty {
            ContentUnavailableView {
                Label(list == .saved ? "No Saved Recipes" : "Nothing Cooked Yet",
                      systemImage: list == .saved ? "bookmark" : "frying.pan")
            } description: {
                Text(list == .saved
                     ? "Tap the bookmark on a recipe to keep it here."
                     : "Tap “I Cooked This” on a recipe. Cooked dishes stay out of Tonight's Top 3 for two weeks.")
            }
        } else {
            List {
                Masthead(leading: list == .saved ? "Your recipe box" : "Cooking history",
                         trailing: "\(items.count) \(items.count == 1 ? "recipe" : "recipes")")
                    .mastheadRow()
                ForEach(items) { item in
                    if let video = item.video {
                        NavigationLink(value: KeptLink(video: video, stale: item.needsRefresh)) {
                            VStack(alignment: .leading, spacing: 4) {
                                VideoRow(video: video)
                                if list == .cooked, let last = item.lastCooked {
                                    Label(cookedLine(item, last: last), systemImage: "frying.pan")
                                        .font(.caption.weight(.semibold))
                                        .foregroundStyle(Theme.herb)
                                }
                            }
                        }
                        .swipeActions {
                            Button(list == .saved ? "Remove" : "Clear", role: .destructive) { remove(item) }
                        }
                        .contextMenu {
                            Button(list == .saved ? "Remove from Saved" : "Clear Cooking History",
                                   systemImage: "trash", role: .destructive) { remove(item) }
                        }
                    }
                }
            }
            .themedList()
        }
    }

    private func cookedLine(_ item: KeptRecipe, last: Date) -> String {
        let times = item.cookedDates.count
        let when = last.formatted(.relative(presentation: .named))
        return times == 1 ? "Cooked \(when)" : "Cooked \(times) times · last \(when)"
    }

    private func remove(_ item: KeptRecipe) {
        withAnimation {
            if list == .saved { item.savedAt = nil } else { item.cookedDates = [] }
            if !item.isSaved && item.cookedDates.isEmpty { context.delete(item) }
        }
    }
}

/// Navigation value for a kept recipe (carries whether its snapshot needs refreshing).
struct KeptLink: Hashable {
    let video: FeedVideo
    let stale: Bool
}

#Preview {
    SavedView(api: APIClient())
        .modelContainer(for: KeptRecipe.self, inMemory: true)
        .environment(FavoritesStore())
}
