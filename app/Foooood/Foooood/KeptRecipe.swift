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
    /// Which meal of that day: "lunch", or nil for dinner (everything planned before 2026-12-22 is dinner).
    var plannedMeal: String? = nil

    var meal: Meal { plannedMeal == Meal.lunch.rawValue ? .lunch : .dinner }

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

/// The two meals the week plan has (owner's ask, 2026-12-22: lunch as well as dinner).
enum Meal: String, CaseIterable, Identifiable {
    case lunch, dinner
    var id: Self { self }
    var title: String { self == .lunch ? "Lunch" : "Dinner" }
    var symbol: String { self == .lunch ? "sun.max" : "moon.stars" }
}

/// What's typed into the week plan's boxes: anything at all ("leftovers", "eat out"), per day and meal.
/// Kept as a setting so it syncs with the household; a pasted YouTube link becomes the video instead.
enum MealNotes {
    static let defaultsKey = "mealNotes"

    static func dayString(_ day: Date) -> String {
        let f = DateFormatter()
        f.calendar = Calendar(identifier: .gregorian)
        f.locale = Locale(identifier: "en_US_POSIX")
        f.timeZone = .current
        f.dateFormat = "yyyy-MM-dd"
        return f.string(from: day)
    }

    static func key(_ day: Date, _ meal: Meal) -> String { "\(dayString(day))|\(meal.rawValue)" }

    static var all: [String: String] {
        (UserDefaults.standard.dictionary(forKey: defaultsKey) as? [String: String]) ?? [:]
    }

    static func set(_ text: String, day: Date, meal: Meal) {
        var notes = all
        let k = key(day, meal)
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmed.isEmpty { notes.removeValue(forKey: k) } else { notes[k] = text }
        // Days already gone are done with.
        let today = dayString(.now)
        notes = notes.filter { $0.key >= today }
        UserDefaults.standard.set(notes, forKey: defaultsKey)
    }

    /// The video id in a YouTube link (watch?v=, youtu.be/, shorts/, live/, embed/), if the text has one.
    static func youTubeID(in text: String) -> String? {
        let pattern = #"(?:youtube\.com/(?:watch\?(?:[^\s]*&)?v=|shorts/|live/|embed/)|youtu\.be/)([A-Za-z0-9_-]{11})"#
        guard let regex = try? NSRegularExpression(pattern: pattern),
              let m = regex.firstMatch(in: text, range: NSRange(text.startIndex..., in: text)),
              let r = Range(m.range(at: 1), in: text) else { return nil }
        return String(text[r])
    }

    /// The text with any YouTube link taken out (the video shows in its place).
    static func removingLinks(_ text: String) -> String {
        text.replacingOccurrences(of: #"\S*(?:youtube\.com|youtu\.be)\S*"#, with: "", options: .regularExpression)
            .trimmingCharacters(in: .whitespacesAndNewlines)
    }
}

