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
                        Section("Method") {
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

            Section {
            } footer: {
                VStack(alignment: .leading, spacing: 6) {
                    if let note = cookedNote { Text(note) }
                    Text("From “\(video.title)” by \(video.channel.title ?? "YouTube").")
                }
            }
        }
        .themedList()
        .safeAreaInset(edge: .bottom) { bottomBar }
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
                Button("Watch on YouTube", systemImage: "play.rectangle") { openURL(video.url) }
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

    private var cookedNote: String? {
        guard let record = kept, let last = record.lastCooked else { return nil }
        let times = record.cookedDates.count
        return "Cooked \(times == 1 ? "once" : "\(times) times"), last \(last.formatted(.relative(presentation: .named))). It'll stay out of Tonight's Top 3 for two weeks."
    }

    /// Always within reach: add the ingredients to the list, or mark it cooked (keeps it out of the Top 3 for two weeks).
    private var bottomBar: some View {
        HStack(spacing: 10) {
            Button {
                showingAddToList = true
            } label: {
                Label(addedToList == nil ? "Add to List" : "Added", systemImage: addedToList == nil ? "cart.badge.plus" : "checkmark")
                    .frame(maxWidth: .infinity)
            }
            .buttonStyle(.bordered)
            .disabled(video.recipe?.ingredients.isEmpty ?? true)
            .sensoryFeedback(.success, trigger: addedToList) { _, new in new != nil }

            Button(action: markCooked) {
                Label("I Cooked This", systemImage: "frying.pan")
                    .frame(maxWidth: .infinity)
            }
            .buttonStyle(.borderedProminent)
            .sensoryFeedback(.success, trigger: justCooked)
        }
        .controlSize(.large)
        .buttonBorderShape(.capsule)
        .fontWeight(.semibold)
        .padding(.horizontal, 16)
        .padding(.vertical, 10)
        .background(.bar)
    }

    // MARK: Sections

    private var headerSection: some View {
        Section {
            Button {
                openURL(video.url)
            } label: {
                ThumbnailView(url: video.thumbnailUrl, cornerRadius: 22)
                    .overlay(alignment: .bottomLeading) {
                        Label("Watch", systemImage: "play.fill")
                            .font(.subheadline.weight(.semibold))
                            .padding(.horizontal, 12)
                            .padding(.vertical, 7)
                            .background(.ultraThinMaterial, in: .capsule)
                            .environment(\.colorScheme, .dark)
                            .foregroundStyle(.white)
                            .padding(12)
                    }
                    // Big enough to enjoy, but a full-screen window doesn't turn it into a billboard.
                    .frame(maxWidth: 640)
                    .frame(maxWidth: .infinity)
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Play the video on YouTube")
            .listRowInsets(EdgeInsets())
            .listRowBackground(Color.clear)

            VStack(alignment: .leading, spacing: 10) {
                Text(([video.channel.title, video.recipe?.region].compactMap { $0 }).joined(separator: " · ").uppercased())
                    .font(.caption.weight(.semibold))
                    .tracking(1.2)
                    .foregroundStyle(Theme.saffron)
                Text(video.displayTitle)
                    .dishTitle(.largeTitle)
                if let summary = video.recipe?.summary {
                    Text(summary)
                        .foregroundStyle(.secondary)
                }
                if let recipe = video.recipe {
                    factsRow(recipe)
                }
            }
            .padding(.vertical, 4)
            .listRowBackground(Color.clear)
        }
    }

    /// TIME · SERVES · DIET between two rules, like a printed menu.
    private func factsRow(_ recipe: Recipe) -> some View {
        let facts: [(String, String)] = [
            recipe.totalMinutes.map { ("Time", "\($0) min") },
            recipe.servings.map { ("Serves", "\($0)") },
            ("Diet", recipe.diet == "egg" ? "Egg" : "Veg"),
        ].compactMap { $0 }
        return HStack(alignment: .top, spacing: 0) {
            ForEach(Array(facts.enumerated()), id: \.offset) { index, fact in
                if index > 0 { Divider().padding(.horizontal, 12) }
                VStack(alignment: .leading, spacing: 2) {
                    Text(fact.0.uppercased())
                        .font(.caption2.weight(.semibold))
                        .tracking(1)
                        .foregroundStyle(.secondary)
                    Text(fact.1)
                        .font(.system(.title3, design: .serif).weight(.bold))
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }
        }
        .padding(.vertical, 10)
        .overlay(alignment: .top) { Rectangle().fill(.primary).frame(height: 1) }
        .overlay(alignment: .bottom) { Rectangle().fill(.primary).frame(height: 1) }
        .accessibilityElement(children: .combine)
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
                            .foregroundStyle(checked ? AnyShapeStyle(Theme.herb) : AnyShapeStyle(.tertiary))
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
        } header: {
            HStack(alignment: .firstTextBaseline) {
                Text("Ingredients")
                    .dishTitle(.title3)
                    .foregroundStyle(.primary)
                Spacer()
                Text("\(checkedIngredients.count) of \(recipe.ingredients.count) ticked")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(checkedIngredients.count == recipe.ingredients.count ? Theme.herb : .secondary)
            }
            .textCase(nil)
        } footer: {
            if let added = addedToList {
                Text("Added \(added) \(added == 1 ? "item" : "items") to your shopping list.")
            } else {
                Text("Tap an ingredient to tick it off while you cook.")
            }
        }
    }

    private func stepsSection(_ recipe: Recipe) -> some View {
        Section {
            ForEach(Array(recipe.steps.enumerated()), id: \.offset) { index, step in
                HStack(alignment: .top, spacing: 12) {
                    Text("\(index + 1)")
                        .font(.system(.title, design: .serif).weight(.bold).monospacedDigit())
                        .foregroundStyle(Theme.saffron)
                        .frame(minWidth: 30, alignment: .leading)
                    Text(step)
                        .padding(.top, 6)
                }
                .padding(.vertical, 4)
                .accessibilityElement(children: .combine)
            }
        } header: {
            Text("Method")
                .dishTitle(.title3)
                .foregroundStyle(.primary)
                .textCase(nil)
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
