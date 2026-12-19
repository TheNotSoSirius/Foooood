//
//  UseByReminders.swift
//  Foooood
//
//  Notifications for food about to go bad: at 9 am the day before an item's use-by day ("Use by tomorrow") and at
//  9 am on the day ("Use today"). Items due the same day share one notification. Rebuilt from the whole inventory
//  whenever it changes, so used-up or tossed items stop reminding.
//

import Foundation
import UserNotifications

enum UseByReminders {
    static let hour = 9
    private static let idPrefix = "useby-"

    /// Asked the first time something goes into the inventory (in context, not at launch).
    static func requestPermissionIfNeeded() async {
        let center = UNUserNotificationCenter.current()
        if await center.notificationSettings().authorizationStatus == .notDetermined {
            _ = try? await center.requestAuthorization(options: [.alert, .sound, .badge])
        }
    }

    static func isDenied() async -> Bool {
        await UNUserNotificationCenter.current().notificationSettings().authorizationStatus == .denied
    }

    struct Due: Sendable {
        let name: String
        let useBy: Date
        var key: String = ""
    }

    static func reschedule(_ items: [Due]) async {
        let center = UNUserNotificationCenter.current()
        let ours = await center.pendingNotificationRequests().map(\.identifier).filter { $0.hasPrefix(idPrefix) }
        center.removePendingNotificationRequests(withIdentifiers: ours)

        let calendar = Calendar.current
        let byDay = Dictionary(grouping: items) { calendar.startOfDay(for: $0.useBy) }
        for (day, group) in byDay {
            let names = Array(Set(group.map { $0.name.capitalized(with: .current) })).sorted()
            let list = names.formatted(.list(type: .and))
            for (offset, isToday) in [(-1, false), (0, true)] {
                guard let date = calendar.date(byAdding: .day, value: offset, to: day),
                      let fire = calendar.date(bySettingHour: hour, minute: 0, second: 0, of: date),
                      fire > .now else { continue }
                let content = UNMutableNotificationContent()
                content.title = isToday ? "Use today" : "Use by tomorrow"
                content.body = isToday ? "\(list): today is the last good day." : "\(list) should be used by tomorrow."
                // Name a dish from Tonight that uses it, when there is one.
                if let dish = DishIndex.dish(using: group.map(\.key).filter { !$0.isEmpty }) {
                    content.body += " Try \(dish)."
                }
                content.sound = .default
                let parts = calendar.dateComponents([.year, .month, .day, .hour, .minute], from: fire)
                let request = UNNotificationRequest(
                    identifier: "\(idPrefix)\(Int(day.timeIntervalSince1970))-\(isToday ? "day" : "before")",
                    content: content,
                    trigger: UNCalendarNotificationTrigger(dateMatching: parts, repeats: false)
                )
                try? await center.add(request)
            }
        }
    }
}
