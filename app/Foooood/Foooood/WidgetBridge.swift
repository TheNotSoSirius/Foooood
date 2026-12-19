//
//  WidgetBridge.swift
//  Foooood
//
//  Phase 4 / Round 4: what the widgets and the cook-timer Live Activity show.
//  - The app writes Tonight's #1 (with a small photo) and the items to use soon into the shared App Group, then asks
//    WidgetKit to redraw. Without the App Group (not set up yet in Xcode) this quietly does nothing.
//  - CookActivity starts a Live Activity per cook-mode timer: the countdown on the Lock Screen and in the Dynamic
//    Island. The widget extension (FooooodWidgets) draws it; its copy of CookTimerAttributes must match this one.
//

import CoreGraphics
import Foundation
import ImageIO
import UniformTypeIdentifiers
import WidgetKit
#if os(iOS)
import ActivityKit
#endif

enum WidgetBridge {
    static let appGroup = "group.com.smitthakkar.foooood"

    struct TonightPick: Codable {
        let title: String
        let channel: String?
        let minutes: Int?
        let videoID: String
        let date: Date
    }

    struct SoonItem: Codable {
        let name: String
        let useBy: Date
    }

    private static var defaults: UserDefaults? { UserDefaults(suiteName: appGroup) }
    private static var folder: URL? { FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: appGroup) }

    /// After Tonight loads: its #1, and a 400 px copy of the photo for the widget.
    static func saveTonight(_ video: FeedVideo?) async {
        guard let video, let defaults, let folder else { return }
        let pick = TonightPick(title: video.displayTitle, channel: video.channel.title, minutes: video.recipe?.totalMinutes,
                               videoID: video.id, date: .now)
        defaults.set(try? JSONEncoder().encode(pick), forKey: "tonight")
        if let url = video.thumbnailUrl, let (data, _) = try? await URLSession.shared.data(from: url), let small = shrink(data) {
            try? small.write(to: folder.appending(path: "tonight.jpg"), options: .atomic)
        }
        WidgetCenter.shared.reloadAllTimelines()
    }

    /// Whenever At Home changes: what goes bad soonest (up to 6).
    static func saveSoon(_ items: [InventoryItem]) {
        guard let defaults else { return }
        let soon = items.filter { $0.remaining > 0 }.sorted { $0.useBy < $1.useBy }.prefix(6)
            .map { SoonItem(name: $0.name.capitalized(with: .current), useBy: $0.useBy) }
        defaults.set(try? JSONEncoder().encode(Array(soon)), forKey: "soon")
        WidgetCenter.shared.reloadAllTimelines()
    }

    private static func shrink(_ data: Data) -> Data? {
        guard let source = CGImageSourceCreateWithData(data as CFData, nil),
              let image = CGImageSourceCreateThumbnailAtIndex(source, 0, [
                  kCGImageSourceCreateThumbnailFromImageAlways: true,
                  kCGImageSourceThumbnailMaxPixelSize: 400,
              ] as CFDictionary) else { return nil }
        let out = NSMutableData()
        guard let destination = CGImageDestinationCreateWithData(out, UTType.jpeg.identifier as CFString, 1, nil) else { return nil }
        CGImageDestinationAddImage(destination, image, [kCGImageDestinationLossyCompressionQuality: 0.8] as CFDictionary)
        return CGImageDestinationFinalize(destination) ? out as Data : nil
    }
}

#if os(iOS)
/// Same shape as the widget extension's copy (ActivityKit matches them by name and fields).
struct CookTimerAttributes: ActivityAttributes {
    struct ContentState: Codable, Hashable {
        var label: String
        var ends: Date
    }

    var dish: String
}

enum CookActivity {
    /// Returns the activity's id, or nil when Live Activities are off (or the widget extension isn't installed).
    static func start(dish: String, label: String, ends: Date) -> String? {
        guard ActivityAuthorizationInfo().areActivitiesEnabled else { return nil }
        let state = CookTimerAttributes.ContentState(label: label, ends: ends)
        let content = ActivityContent(state: state, staleDate: ends.addingTimeInterval(5 * 60))
        return (try? Activity.request(attributes: CookTimerAttributes(dish: dish), content: content, pushType: nil))?.id
    }

    static func end(_ id: String?) {
        guard let id else { return }
        Task {
            for activity in Activity<CookTimerAttributes>.activities where activity.id == id {
                await activity.end(nil, dismissalPolicy: .immediate)
            }
        }
    }
}
#endif
