//
//  PickHistory.swift
//  Foooood
//
//  Remembers which videos were Tonight's Top 3, and on which day, so the server can avoid
//  re-picking them for a week. Today's picks are NOT avoided, so reopening the app keeps them.
//

import Foundation

struct PickHistory {
    private static let key = "pickHistory"   // [videoID: "yyyy-MM-dd" first shown as a pick]
    private static let keepDays = 7

    private let defaults: UserDefaults
    private let calendar = Calendar.current

    init(defaults: UserDefaults = .standard) {
        self.defaults = defaults
    }

    /// The local calendar day ("2026-12-16"). Local, not UTC: in Chicago the UTC date flips at 6 pm, mid-dinner.
    private func day(_ date: Date) -> String {
        date.formatted(Date.ISO8601FormatStyle(timeZone: .current).year().month().day())
    }

    private var stored: [String: String] {
        get { defaults.dictionary(forKey: Self.key) as? [String: String] ?? [:] }
        nonmutating set { defaults.set(newValue, forKey: Self.key) }
    }

    /// Picks from the last week, not counting today's.
    func avoidList(now: Date = .now) -> [String] {
        let today = day(now)
        let cutoff = day(calendar.date(byAdding: .day, value: -Self.keepDays, to: now) ?? now)
        return stored.filter { $0.value != today && $0.value >= cutoff }.map(\.key).sorted()
    }

    /// Note today's picks (keeps the first day each was shown) and forget anything older than a week.
    func record(_ videoIDs: [String], now: Date = .now) {
        let today = day(now)
        let cutoff = day(calendar.date(byAdding: .day, value: -Self.keepDays, to: now) ?? now)
        var history = stored.filter { $0.value >= cutoff }
        for id in videoIDs where history[id] == nil {
            history[id] = today
        }
        stored = history
    }
}
