//
//  RecipeView.swift
//  Foooood
//
//  One recipe: dish, quick facts, ingredients (tap to tick off while cooking), steps, and the video.
//  If the recipe hasn't been read yet, the server reads it with Claude when this screen opens.
//

import SwiftUI

struct RecipeView: View {
    let api: APIClient
    @State private var video: FeedVideo
    @State private var phase: Phase
    @State private var checkedIngredients: Set<Int> = []
    @Environment(\.openURL) private var openURL

    private enum Phase: Equatable {
        case ready
        case loading
        case failed(String)
    }

    init(video: FeedVideo, api: APIClient) {
        self.api = api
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
                                Image(systemName: "play.circle").foregroundStyle(.orange)
                            }
                        }
                    }
                }
            } else {
                missingRecipeSection
            }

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
        .navigationTitle(video.displayTitle)
        #if os(iOS)
        .navigationBarTitleDisplayMode(.inline)
        #endif
        .toolbar {
            ToolbarItem(placement: .primaryAction) {
                ShareLink(item: video.url) {
                    Label("Share", systemImage: "square.and.arrow.up")
                }
            }
        }
        .task {
            if video.recipe == nil { await loadRecipe() }
        }
    }

    // MARK: Sections

    private var headerSection: some View {
        Section {
            Button {
                openURL(video.url)
            } label: {
                AsyncImage(url: video.thumbnailUrl) { phase in
                    if let image = phase.image {
                        image.resizable().scaledToFill()
                    } else {
                        Rectangle().fill(.quaternary)
                    }
                }
                .aspectRatio(16 / 9, contentMode: .fit)
                .clipShape(.rect(cornerRadius: 12))
                .overlay {
                    Image(systemName: "play.circle.fill")
                        .font(.system(.largeTitle))
                        .symbolRenderingMode(.palette)
                        .foregroundStyle(.white, .black.opacity(0.55))
                }
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Play the video on YouTube")
            .listRowInsets(EdgeInsets(top: 8, leading: 8, bottom: 8, trailing: 8))

            VStack(alignment: .leading, spacing: 8) {
                Text(video.displayTitle)
                    .font(.title2.weight(.bold))
                if let summary = video.recipe?.summary {
                    Text(summary)
                        .foregroundStyle(.secondary)
                }
                if let recipe = video.recipe {
                    ViewThatFits(in: .horizontal) {
                        HStack(spacing: 16) { facts(recipe) }
                        VStack(alignment: .leading, spacing: 6) { facts(recipe) }
                    }
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
                }
            }
            .padding(.vertical, 4)
        }
    }

    @ViewBuilder
    private func facts(_ recipe: Recipe) -> some View {
        if let minutes = recipe.totalMinutes {
            Label("\(minutes) min", systemImage: "clock")
        }
        if let servings = recipe.servings {
            Label("Serves \(servings)", systemImage: "person.2")
        }
        if let region = recipe.region {
            Label(region, systemImage: "mappin.and.ellipse")
        }
        Label(recipe.dietLabel, systemImage: "leaf")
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
        } header: {
            Text("Ingredients")
        } footer: {
            Text("Tap an ingredient to tick it off while you cook.")
        }
    }

    private func stepsSection(_ recipe: Recipe) -> some View {
        Section("Steps") {
            ForEach(Array(recipe.steps.enumerated()), id: \.offset) { index, step in
                HStack(alignment: .firstTextBaseline, spacing: 12) {
                    Text("\(index + 1)")
                        .font(.headline.monospacedDigit())
                        .foregroundStyle(.tint)
                        .frame(minWidth: 24, alignment: .trailing)
                    Text(step)
                }
                .padding(.vertical, 2)
                .accessibilityElement(children: .combine)
            }
        }
    }

    private var watchOnlySection: some View {
        Section {
            Label {
                Text("This video doesn't write the recipe down, so the ingredients and steps are only in the video.")
            } icon: {
                Image(systemName: "play.circle").foregroundStyle(.orange)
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
            updated.recipe = fresh.recipe
            updated.recipeStatus = fresh.recipeStatus
            video = updated
            phase = .ready
        } catch let error where error.isCancellation {
            phase = .ready
        } catch {
            phase = .failed(error.localizedDescription)
        }
    }
}

#Preview("Recipe") {
    NavigationStack {
        RecipeView(video: FeedVideo.samples[0], api: APIClient())
    }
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
}

#Preview("Largest text") {
    NavigationStack {
        RecipeView(video: FeedVideo.samples[0], api: APIClient())
    }
    .dynamicTypeSize(.accessibility5)
}
