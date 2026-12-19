//
//  RecipeView.swift
//  Foooood
//
//  One recipe: dish, quick facts, ingredients (tap to tick off while cooking), steps, and the video.
//  If the recipe hasn't been read yet, the server reads it with Claude when this screen opens.
//

import SwiftData
import SwiftUI

struct RecipeView: View {
    let api: APIClient
    /// Opened from Saved with a snapshot older than 25 days: refresh it from the server.
    let refreshIfStale: Bool
    @State private var video: FeedVideo
    @State private var phase: Phase
    @State private var checkedIngredients: Set<Int> = []
    @State private var kept: KeptRecipe?
    @State private var justCooked = false
    @State private var showingAddToList = false
    @State private var addedToList: Int?
    @Environment(\.openURL) private var openURL
    @Environment(\.modelContext) private var context

    private enum Phase: Equatable {
        case ready
        case loading
        case failed(String)
    }

    init(video: FeedVideo, api: APIClient, refreshIfStale: Bool = false) {
        self.api = api
        self.refreshIfStale = refreshIfStale
        _video = State(initialValue: video)
        _phase = State(initialValue: video.recipe == nil ? .loading : .ready)
    }

    var body: some View {
        List {
            headerSection

            if let recipe = video.recipe {
                if recipe.watchOnly {
                    watchOnlySection
                } else {
                    if !recipe.ingredients.isEmpty { ingredientsSection(recipe) }
                    if !recipe.steps.isEmpty {
                        stepsSection(recipe)
                    } else {
                        Section("Steps") {
                            Label {
                                Text("The method isn't written down for this one. Watch the video for the steps.")
                            } icon: {
                                Image(systemName: "play.circle").foregroundStyle(Theme.saffron)
                            }
                        }
                    }
                }
            } else {
                missingRecipeSection
            }

            cookedSection

            Section {
                Button {
                    openURL(video.url)
                } label: {
                    Label("Watch on YouTube", systemImage: "play.rectangle.fill")
                        .frame(maxWidth: .infinity)
                }
                .buttonStyle(.borderedProminent)
                .controlSize(.large)
                .listRowBackground(Color.clear)
                .listRowInsets(EdgeInsets())
            } footer: {
                Text("From “\(video.title)” by \(video.channel.title ?? "YouTube").")
            }
        }
        .themedList()
        .navigationTitle(video.displayTitle)
        #if os(iOS)
        .navigationBarTitleDisplayMode(.inline)
        #endif
        .toolbar {
            ToolbarItem(placement: .primaryAction) {
                Button(isSaved ? "Saved" : "Save", systemImage: isSaved ? "bookmark.fill" : "bookmark") {
                    toggleSaved()
                }
                .sensoryFeedback(.success, trigger: isSaved) { _, new in new }
                .accessibilityHint(isSaved ? "Removes it from Saved" : "Keeps it in Saved")
            }
            ToolbarItem(placement: .primaryAction) {
                ShareLink(item: video.url) {
                    Label("Share", systemImage: "square.and.arrow.up")
                }
            }
        }
        .sheet(isPresented: $showingAddToList) {
            if let recipe = video.recipe {
                AddToListSheet(recipeTitle: recipe.title, ingredients: recipe.ingredients) { count in
                    addedToList = count
                }
            }
        }
        .task {
            kept = context.kept(video.id)
            if video.recipe == nil || refreshIfStale { await loadRecipe() }
        }
    }

    // MARK: Saved / cooked

    private var isSaved: Bool { kept?.isSaved ?? false }

    private func toggleSaved() {
        let record = kept ?? context.keptOrNew(video)
        record.update(from: video)
        record.savedAt = record.isSaved ? nil : .now
        if !record.isSaved && record.cookedDates.isEmpty {
            context.delete(record)
            kept = nil
        } else {
            kept = record
        }
    }

    private func markCooked() {
        let record = kept ?? context.keptOrNew(video)
        record.update(from: video)
        record.cookedDates.append(.now)
        kept = record
        justCooked.toggle()
    }

    private var cookedSection: some View {
        Section {
            Button(action: markCooked) {
                Label("I Cooked This", systemImage: "frying.pan")
                    .frame(maxWidth: .infinity)
            }
            .buttonStyle(.bordered)
            .controlSize(.large)
            .sensoryFeedback(.success, trigger: justCooked)
            .listRowBackground(Color.clear)
            .listRowInsets(EdgeInsets())
        } footer: {
            if let record = kept, let last = record.lastCooked {
                let times = record.cookedDates.count
                Text("Cooked \(times == 1 ? "once" : "\(times) times"), last \(last.formatted(.relative(presentation: .named))). It'll stay out of Tonight's Top 3 for two weeks.")
            } else {
                Text("Marks it as cooked so it isn't suggested again for a while.")
            }
        }
    }

    // MARK: Sections

    private var headerSection: some View {
        Section {
            Button {
                openURL(video.url)
            } label: {
                ThumbnailView(url: video.thumbnailUrl, cornerRadius: 12)
                    .overlay {
                        Image(systemName: "play.circle.fill")
                            .font(.system(.largeTitle))
                            .symbolRenderingMode(.palette)
                            .foregroundStyle(.white, .black.opacity(0.55))
                    }
                    // Big enough to enjoy, but a full-screen window doesn't turn it into a billboard.
                    .frame(maxWidth: 640)
                    .frame(maxWidth: .infinity)
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Play the video on YouTube")
            .listRowInsets(EdgeInsets(top: 8, leading: 8, bottom: 8, trailing: 8))

            VStack(alignment: .leading, spacing: 8) {
                Text(video.displayTitle)
                    .dishTitle(.title)
                if let summary = video.recipe?.summary {
                    Text(summary)
                        .foregroundStyle(.secondary)
                }
                if let recipe = video.recipe {
                    ViewThatFits(in: .horizontal) {
                        HStack(spacing: 6) { facts(recipe) }
                        VStack(alignment: .leading, spacing: 6) { facts(recipe) }
                    }
                }
            }
            .padding(.vertical, 4)
        }
    }

    @ViewBuilder
    private func facts(_ recipe: Recipe) -> some View {
        if let minutes = recipe.totalMinutes {
            Chip(text: "\(minutes) min", systemImage: "clock")
        }
        if let servings = recipe.servings {
            Chip(text: "Serves \(servings)", systemImage: "person.2", color: Theme.gold)
        }
        if let region = recipe.region {
            Chip(text: region, systemImage: "mappin.and.ellipse", color: Theme.chili)
        }
        Chip(text: recipe.dietLabel, systemImage: "leaf", color: Theme.herb)
    }

    private func ingredientsSection(_ recipe: Recipe) -> some View {
        Section {
            ForEach(Array(recipe.ingredients.enumerated()), id: \.offset) { index, ingredient in
                let checked = checkedIngredients.contains(index)
                Button {
                    if checked { checkedIngredients.remove(index) } else { checkedIngredients.insert(index) }
                } label: {
                    HStack(alignment: .firstTextBaseline, spacing: 12) {
                        Image(systemName: checked ? "checkmark.circle.fill" : "circle")
                            .foregroundStyle(checked ? AnyShapeStyle(.tint) : AnyShapeStyle(.tertiary))
                            .contentTransition(.symbolEffect(.replace))
                        VStack(alignment: .leading, spacing: 2) {
                            Text(ingredient.text)
                                .strikethrough(checked)
                                .foregroundStyle(checked ? .secondary : .primary)
                            if ingredient.optional {
                                Text("Optional")
                                    .font(.caption)
                                    .foregroundStyle(.secondary)
                            }
                        }
                    }
                    .contentShape(.rect)
                }
                .buttonStyle(.plain)
                .accessibilityAddTraits(checked ? .isSelected : [])
                .accessibilityHint("Ticks the ingredient off")
            }
            Button {
                showingAddToList = true
            } label: {
                Label("Add to Shopping List", systemImage: "cart.badge.plus")
            }
            .sensoryFeedback(.success, trigger: addedToList) { _, new in new != nil }
        } header: {
            Text("Ingredients")
        } footer: {
            if let added = addedToList {
                Text("Added \(added) \(added == 1 ? "item" : "items") to your shopping list.")
            } else {
                Text("Tap an ingredient to tick it off while you cook.")
            }
        }
    }

    private func stepsSection(_ recipe: Recipe) -> some View {
        Section("Steps") {
            ForEach(Array(recipe.steps.enumerated()), id: \.offset) { index, step in
                HStack(alignment: .top, spacing: 12) {
                    Text("\(index + 1)")
                        .font(.subheadline.weight(.bold).monospacedDigit())
                        .foregroundStyle(.white)
                        .frame(minWidth: 26, minHeight: 26)
                        .background(Theme.saffron, in: .circle)
                    Text(step)
                        .padding(.top, 3)
                }
                .padding(.vertical, 4)
                .accessibilityElement(children: .combine)
            }
        }
    }

    private var watchOnlySection: some View {
        Section {
            Label {
                Text("This video doesn't write the recipe down, so the ingredients and steps are only in the video.")
            } icon: {
                Image(systemName: "play.circle").foregroundStyle(Theme.saffron)
            }
        }
    }

    @ViewBuilder
    private var missingRecipeSection: some View {
        Section {
            switch phase {
            case .loading:
                HStack(spacing: 12) {
                    ProgressView()
                    Text("Reading the recipe…")
                        .foregroundStyle(.secondary)
                }
            case .failed(let message):
                VStack(alignment: .leading, spacing: 8) {
                    Text(message)
                        .foregroundStyle(.secondary)
                    Button("Try Again") { Task { await loadRecipe() } }
                }
            case .ready:
                Text("The recipe isn't available right now. You can still watch the video.")
                    .foregroundStyle(.secondary)
            }
        }
    }

    // MARK: Loading

    private func loadRecipe() async {
        phase = .loading
        do {
            let fresh = try await api.recipe(videoID: video.id)
            // Keep the list's search group; take the recipe from the server.
            var updated = video
            if fresh.recipe != nil || updated.recipe == nil {
                updated.recipe = fresh.recipe
                updated.recipeStatus = fresh.recipeStatus
            }
            video = updated
            kept?.update(from: updated)
            phase = .ready
        } catch let error where error.isCancellation {
            phase = .ready
        } catch {
            // A failed refresh of a saved recipe keeps showing the saved copy.
            phase = video.recipe == nil ? .failed(error.localizedDescription) : .ready
        }
    }
}

#Preview("Recipe") {
    NavigationStack {
        RecipeView(video: FeedVideo.samples[0], api: APIClient())
    }
    .modelContainer(for: [KeptRecipe.self, ShoppingItem.self], inMemory: true)
}

#Preview("Watch only") {
    var video = FeedVideo.samples[1]
    video.recipe = Recipe(
        title: "Gond Ladoo", summary: "Winter energy balls with edible gum, nuts and jaggery.",
        cuisine: "Indian", region: "Punjabi", diet: "vegetarian", totalMinutes: nil, servings: nil,
        watchOnly: true, ingredients: [], steps: []
    )
    return NavigationStack {
        RecipeView(video: video, api: APIClient())
    }
    .modelContainer(for: [KeptRecipe.self, ShoppingItem.self], inMemory: true)
}

#Preview("Largest text") {
    NavigationStack {
        RecipeView(video: FeedVideo.samples[0], api: APIClient())
    }
    .dynamicTypeSize(.accessibility5)
    .modelContainer(for: [KeptRecipe.self, ShoppingItem.self], inMemory: true)
}
