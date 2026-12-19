//
//  FooooodApp.swift
//  Foooood
//
//  Created by Smit Thakkar on 12/14/26.
//

import SwiftUI
import SwiftData
import UserNotifications

/// Shows Foooood's own notifications (cook timers, use-by reminders) even while the app is open.
final class NotificationPresenter: NSObject, UNUserNotificationCenterDelegate {
    static let shared = NotificationPresenter()

    func userNotificationCenter(_ center: UNUserNotificationCenter,
                                willPresent notification: UNNotification) async -> UNNotificationPresentationOptions {
        [.banner, .sound, .list]
    }
}

@main
struct FooooodApp: App {
    @State private var prefs = PreferencesStore()

    init() {
        UNUserNotificationCenter.current().delegate = NotificationPresenter.shared
    }

    var sharedModelContainer: ModelContainer = {
        let schema = Schema([KeptRecipe.self, ShoppingItem.self, InventoryItem.self])
        // A store of its own ("Foooood"), so the template's old Item store never needs migrating.
        let configuration = ModelConfiguration("Foooood", schema: schema, isStoredInMemoryOnly: false)
        do {
            return try ModelContainer(for: schema, configurations: [configuration])
        } catch {
            fatalError("Could not create ModelContainer: \(error)")
        }
    }()

    var body: some Scene {
        WindowGroup {
            ContentView()
                .environment(prefs)
        }
        .modelContainer(sharedModelContainer)
        #if os(iOS)
        .backgroundTask(.appRefresh(PriceWatch.taskID)) { [container = sharedModelContainer] in
            await PriceWatch.backgroundRun(container: container)
        }
        #endif
        #if os(macOS)
        .defaultSize(width: 900, height: 760)
        .windowResizability(.contentMinSize)
        #endif

        #if os(macOS)
        // Foooood ▸ Settings… (⌘,)
        Settings {
            PreferencesView(showsDoneButton: false)
                .environment(prefs)
        }
        #endif
    }
}
