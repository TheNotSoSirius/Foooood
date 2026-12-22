//
//  FeedModels.swift
//  Foooood
//
//  Shapes returned by the Worker's /v1/tonight and /v1/search endpoints.
//

import Foundation

struct FeedVideo: Codable, Identifiable, Hashable, Sendable {
    struct Channel: Codable, Hashable, Sendable {
        let id: String
        let title: String?
        /// True when this is one of the owner's approved channels.
        let approved: Bool
        /// The channel's own YouTube picture (approved channels; re-read weekly by the server). Nil: show initials.
        var logoUrl: URL? = nil
    }

    let id: String
    let url: URL
    let title: String
    let channel: Channel
    let thumbnailUrl: URL?
    let durationSeconds: Int?
    let views: Int?
    let likes: Int?
    let publishedAt: Date
    /// Search only: "top_pick", "favorite", "channel" or "other".
    var group: String? = nil
    /// Read by Claude. Nil while unread or when recipes are paused.
    var recipe: Recipe? = nil
    /// "ready", "watch_only", "pending" or "unavailable".
    var recipeStatus: String? = nil
    /// Tonight's Top 3 only: why it was picked, e.g. "From Your Food Lab · 2.1× its usual views · 35 min".
    var pickReason: String? = nil
    /// Tonight's cards: "top3" (Tonight's Top 3) or "favorite" (more top dinners from the favorite channels).
    var pickGroup: String? = nil

    /// English dish name when the recipe has been read, otherwise the video's title.
    var displayTitle: String { recipe?.title ?? title }
}

struct Recipe: Codable, Hashable, Sendable {
    struct Ingredient: Codable, Hashable, Sendable {
        let name: String
        let text: String
        let quantity: Double?
        let unit: String?
        let optional: Bool
    }

    let title: String
    let summary: String?
    let cuisine: String
    let region: String?
    /// "vegetarian", "egg" or "vegan".
    let diet: String
    let totalMinutes: Int?
    let servings: Int?
    /// The ingredients and steps aren't written down; they're only in the video.
    let watchOnly: Bool
    let ingredients: [Ingredient]
    let steps: [String]
    /// main, bread, side, snack, breakfast, dessert, drink, condiment, unknown, or nil.
    var course: String? = nil

    /// Only egg vs vegetarian: Claude's "vegan" guesses aren't reliable (ghee and curd are often unlisted).
    var dietLabel: String { diet == "egg" ? "Contains egg" : "Vegetarian" }
}

struct RecipeResponse: Decodable, Sendable {
    let video: FeedVideo
}

struct TonightResponse: Decodable, Sendable {
    /// Tonight's Top 3 (not repeated in `results`).
    var picks: [FeedVideo]? = nil
    let results: [FeedVideo]
    let warnings: [String]
    /// True when a Refresh came too soon after the last one (invited households: every 5 minutes).
    var refreshSkipped: Bool? = nil
}

struct SearchResponse: Decodable, Sendable {
    let query: String
    let cached: Bool
    let results: [FeedVideo]
    var warnings: [String]? = nil
}

struct ChannelInfo: Decodable, Identifiable, Hashable, Sendable {
    let id: String
    let name: String
    let subscriberCount: Int?
    let approved: Int
    let enabled: Int
    /// The channel's YouTube picture (since 2026-12-22). A var with a default so older call sites still work.
    var logoUrl: URL? = nil
    /// 1 when it was added from the suggested channels (so it can be unsubscribed from the app).
    var suggested: Int? = nil
}

/// A big vegetarian-friendly channel the owner doesn't follow yet (GET /v1/channels/suggested).
struct SuggestedChannel: Decodable, Identifiable, Hashable, Sendable {
    let id: String
    let name: String
    let handle: String?
    /// "indian" or "international".
    let region: String
    let subscriberCount: Int?
    let viewCount: Int?
    let logoUrl: URL?

    var asChannel: FeedVideo.Channel { FeedVideo.Channel(id: id, title: name, approved: false, logoUrl: logoUrl) }

    /// "12.4M subscribers · 3.1B views"
    var statsLine: String {
        var parts: [String] = []
        if let subscriberCount { parts.append("\(subscriberCount.formatted(.number.notation(.compactName))) subscribers") }
        if let viewCount { parts.append("\(viewCount.formatted(.number.notation(.compactName))) views") }
        return parts.joined(separator: " · ")
    }
}

/// A channel found with the channel list's search bar (GET /v1/channels/find).
struct FoundChannel: Decodable, Identifiable, Hashable, Sendable {
    let id: String
    let name: String
    let handle: String?
    let subscriberCount: Int?
    let viewCount: Int?
    let logoUrl: URL?
    let subscribed: Bool

    var asChannel: FeedVideo.Channel { FeedVideo.Channel(id: id, title: name, approved: subscribed, logoUrl: logoUrl) }

    /// "@hebbars.kitchen · 12.4M subscribers"
    var statsLine: String {
        var parts: [String] = []
        if let handle { parts.append(handle) }
        if let subscriberCount { parts.append("\(subscriberCount.formatted(.number.notation(.compactName))) subscribers") }
        return parts.joined(separator: " · ")
    }
}

struct FindChannelsResponse: Decodable, Sendable {
    let query: String
    /// "handle", "search" or "cache".
    let source: String
    let channels: [FoundChannel]
    let searchesLeft: Int
}

struct SuggestedChannelsResponse: Decodable, Sendable {
    let channels: [SuggestedChannel]
}

struct ChannelsResponse: Decodable, Sendable {
    let channels: [ChannelInfo]
}

/// Loading state shared by the feed screens.
enum LoadPhase<Value> {
    case idle
    case loading
    case loaded(Value)
    case failed(String)
}

extension FeedVideo {
    /// Formats seconds as 4:05 or 1:02:03.
    static func durationText(_ seconds: Int) -> String {
        let h = seconds / 3600, m = (seconds % 3600) / 60, s = seconds % 60
        return h > 0
            ? String(format: "%d:%02d:%02d", h, m, s)
            : String(format: "%d:%02d", m, s)
    }

    static let sampleRecipe = Recipe(
        title: "Kashmiri Dum Aloo",
        summary: "Baby potatoes slow-cooked in a fragrant, mildly spicy yogurt gravy.",
        cuisine: "Indian",
        region: "Kashmiri",
        diet: "vegetarian",
        totalMinutes: 45,
        servings: 4,
        watchOnly: false,
        ingredients: [
            .init(name: "baby potato", text: "12 baby potatoes, boiled and peeled", quantity: 12, unit: "piece", optional: false),
            .init(name: "curd", text: "1 cup curd, whisked", quantity: 1, unit: "cup", optional: false),
            .init(name: "kashmiri chili powder", text: "2 tsp Kashmiri red chilli powder", quantity: 2, unit: "tsp", optional: false),
            .init(name: "fennel powder", text: "1 tsp fennel (saunf) powder", quantity: 1, unit: "tsp", optional: false),
            .init(name: "kasuri methi", text: "A pinch of kasuri methi", quantity: nil, unit: "pinch", optional: true),
        ],
        steps: [
            "Prick the boiled potatoes all over and shallow-fry until golden.",
            "Whisk the curd with chilli powder, fennel and ginger powder.",
            "Cook the spiced curd on low heat, stirring, until oil separates.",
            "Add the potatoes, cover and cook on dum for 15 minutes.",
        ]
    )

    static let samples: [FeedVideo] = [
        FeedVideo(
            id: "sample1",
            url: URL(string: "https://www.youtube.com/watch?v=sample1")!,
            title: "सरसों का साग, मक्की की रोटी बिना टूटे फूली-फूली । Sarson Ka Saag Makki Ki Roti Recipe, Winter Special",
            channel: .init(id: "UCgoxyzvouZM-tCgsYzrYtyg", title: "NishaMadhulika", approved: true),
            thumbnailUrl: nil,
            durationSeconds: 471,
            views: 393_028,
            likes: 9_000,
            publishedAt: .now.addingTimeInterval(-2 * 86_400),
            recipe: sampleRecipe,
            recipeStatus: "ready"
        ),
        FeedVideo(
            id: "sample2",
            url: URL(string: "https://www.youtube.com/watch?v=sample2")!,
            title: "Gond Ladoo Recipe | Winter Special Healthy Ladoo with Dry Fruits",
            channel: .init(id: "UCPPIsrNlEkaFQBk-4uNkOaw", title: "Hebbars Kitchen", approved: true),
            thumbnailUrl: nil,
            durationSeconds: 164,
            views: 12_479,
            likes: 600,
            publishedAt: .now.addingTimeInterval(-3_600)
        ),
        FeedVideo(
            id: "sample3",
            url: URL(string: "https://www.youtube.com/watch?v=sample3")!,
            title: "Paneer Makhani Handi | Creamy Paneer Recipe",
            channel: .init(id: "UCother", title: "Cooking With Chef Ashok", approved: false),
            thumbnailUrl: nil,
            durationSeconds: 3_723,
            views: nil,
            likes: nil,
            publishedAt: .now.addingTimeInterval(-40 * 86_400)
        ),
    ]
}
