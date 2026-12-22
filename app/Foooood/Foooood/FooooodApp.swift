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
    @State private var prefs = PreferencesStore.shared
    @State private var router = AppRouter.shared
    /// Favorite channels, for every window and sheet (provided here, at the top, so no screen is without them).
    @State private var favorites = FavoritesStore.shared

    init() {
        UNUserNotificationCenter.current().delegate = NotificationPresenter.shared
        // A bigger image cache on disk, so video thumbnails and channel pictures seen before still show offline.
        URLCache.shared = URLCache(memoryCapacity: 64 << 20, diskCapacity: 512 << 20)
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
                .environment(router)
                .environment(favorites)
        }
        .modelContainer(sharedModelContainer)
        // Menu bar on the Mac, and keyboard shortcuts on an iPad with a keyboard.
        .commands {
            CommandGroup(replacing: .newItem) {
                Button("New List Item") {
                    router.openKitchen(.list)
                    router.addItemRequest += 1
                }
                .keyboardShortcut("n")
            }
            CommandMenu("Go") {
                Button("Tonight") { router.tab = .tonight }.keyboardShortcut("1")
                Button("Kitchen") { router.openKitchen(.list) }.keyboardShortcut("2")
                Button("At Home") { router.openKitchen(.pantry) }.keyboardShortcut("2", modifiers: [.command, .shift])
                Button("Staples") { router.openKitchen(.staples) }.keyboardShortcut("4")
                Button("Shopping") { router.tab = .shopping }.keyboardShortcut("3")
                Divider()
                Button("Find a Recipe") { router.openSearch() }.keyboardShortcut("f")
            }
        }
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
                .environment(favorites)
                .environment(router)
        }
        #endif
    }
}
