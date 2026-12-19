//
//  CookTimers.swift
//  Foooood
//
//  Kitchen timers started from a step ("simmer for 8 minutes"). Each one also schedules a local notification,
//  so it rings with the phone locked or the app in the background.
//

import Foundation
import Observation
import UserNotifications

@Observable
final class CookTimers {
    static let shared = CookTimers()
    static let idPrefix = "cook-timer-"

    struct Running: Identifiable, Equatable {
        let id: UUID
        let label: String
        let ends: Date
        /// The Live Activity showing it on the Lock Screen (iPhone), if one started.
        var activityID: String? = nil
    }

    private(set) var running: [Running] = []

    func start(_ label: String, seconds: Int, dish: String = "Foooood") {
        var timer = Running(id: UUID(), label: label, ends: .now.addingTimeInterval(TimeInterval(seconds)))
        #if os(iOS)
        timer.activityID = CookActivity.start(dish: dish, label: label, ends: timer.ends)
        #endif
        running.append(timer)
        let content = UNMutableNotificationContent()
        content.title = "Timer done"
        content.body = label
        content.sound = .default
        let trigger = UNTimeIntervalNotificationTrigger(timeInterval: TimeInterval(seconds), repeats: false)
        let request = UNNotificationRequest(identifier: Self.idPrefix + timer.id.uuidString, content: content, trigger: trigger)
        Task {
            await UseByReminders.requestPermissionIfNeeded()
            try? await UNUserNotificationCenter.current().add(request)
        }
    }

    func cancel(_ timer: Running) {
        running.removeAll { $0.id == timer.id }
        #if os(iOS)
        CookActivity.end(timer.activityID)
        #endif
        UNUserNotificationCenter.current().removePendingNotificationRequests(withIdentifiers: [Self.idPrefix + timer.id.uuidString])
    }
}

/// Times written in a step: "8 minutes", "2-3 mins", "1 hour", "30 seconds".
enum StepTimes {
    struct Found: Hashable {
        let label: String
        let seconds: Int
    }

    static func find(in step: String) -> [Found] {
        let pattern = #"(\d+(?:\.\d+)?)(?:\s*(?:-|–|to)\s*(\d+(?:\.\d+)?))?\s*(hours?|hrs?|minutes?|mins?|seconds?|secs?)\b"#
        guard let regex = try? NSRegularExpression(pattern: pattern, options: [.caseInsensitive]) else { return [] }
        let text = step as NSString
        var found: [Found] = []
        for match in regex.matches(in: step, range: NSRange(location: 0, length: text.length)) {
            guard let first = Double(text.substring(with: match.range(at: 1))) else { continue }
            let unit = text.substring(with: match.range(at: 3)).lowercased()
            let perUnit: Double = unit.hasPrefix("h") ? 3600 : unit.hasPrefix("s") ? 1 : 60
            // A range ("8-10 minutes"): start the shorter time; it's easy to add a few more.
            let seconds = Int(first * perUnit)
            guard (10...6 * 3600).contains(seconds) else { continue }
            let item = Found(label: text.substring(with: match.range), seconds: seconds)
            if !found.contains(item) { found.append(item) }
        }
        return found
    }
}
