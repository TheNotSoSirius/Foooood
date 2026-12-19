//
//  KeptRecipe.swift
//  Foooood
//
//  A recipe the owner saved or cooked, stored on this device with SwiftData.
//  Keeps a snapshot of the recipe so Saved works offline; snapshots older than 25 days are refreshed
//  from the server when opened (YouTube data must be refreshed within 30 days).
//

import Foundation
import SwiftData

@Model
final class KeptRecipe {
    // Note: if iCloud sync is added later, CloudKit doesn't allow unique attributes; dedupe in code instead.
    @Attribute(.unique) var videoID: String
    /// JSON of the FeedVideo (with its recipe) at the time it was saved or last refreshed.
    var snapshot: Data
    var snapshotAt: Date
    var savedAt: Date?
    var cookedDates: [Date]
    /// The day it's planned for in the week plan (start of that day), if any.
    var plannedFor: Date? = nil

    init(video: FeedVideo) {
        videoID = video.id
        snapshot = (try? JSONEncoder().encode(video)) ?? Data()
        snapshotAt = .now
        savedAt = nil
        cookedDates = []
    }

    var video: FeedVideo? { try? JSONDecoder().decode(FeedVideo.self, from: snapshot) }
    var lastCooked: Date? { cookedDates.max() }
    var isSaved: Bool { savedAt != nil }
    /// Nothing left to keep it for: not saved, never cooked, not planned.
    var isUnused: Bool { savedAt == nil && cookedDates.isEmpty && plannedFor == nil }
    var needsRefresh: Bool { snapshotAt < .now.addingTimeInterval(-25 * 86_400) }

    func update(from video: FeedVideo) {
        guard video.recipe != nil, let data = try? JSONEncoder().encode(video) else { return }
        snapshot = data
        snapshotAt = .now
    }
}

extension ModelContext {
    /// The kept record for a video, if any.
    func kept(_ videoID: String) -> KeptRecipe? {
        var descriptor = FetchDescriptor<KeptRecipe>(predicate: #Predicate { $0.videoID == videoID })
        descriptor.fetchLimit = 1
        return try? fetch(descriptor).first
    }

    /// The kept record for a video, created if needed.
    func keptOrNew(_ video: FeedVideo) -> KeptRecipe {
        if let existing = kept(video.id) { return existing }
        let new = KeptRecipe(video: video)
        insert(new)
        return new
    }

    /// Videos cooked in the last `days` days: kept out of Tonight's Top 3.
    func recentlyCookedIDs(days: Int = 14) -> [String] {
        let cutoff = Date.now.addingTimeInterval(-Double(days) * 86_400)
        let all = (try? fetch(FetchDescriptor<KeptRecipe>())) ?? []
        return all.filter { ($0.lastCooked ?? .distantPast) > cutoff }.map(\.videoID)
    }
}
