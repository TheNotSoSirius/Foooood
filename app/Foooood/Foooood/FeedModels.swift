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
}

struct TonightResponse: Decodable, Sendable {
    let results: [FeedVideo]
    let warnings: [String]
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
            publishedAt: .now.addingTimeInterval(-2 * 86_400)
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
