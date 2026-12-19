//
//  FooooodWidgets.swift
//  FooooodWidgets
//
//  Tonight's #1 (Home Screen) and Use Soon (Home Screen and Lock Screen). The app writes their data into the
//  shared App Group (WidgetBridge in the app); these only read it.
//

import SwiftUI
import WidgetKit

enum Palette {
    static let saffron = Color(red: 0.84, green: 0.40, blue: 0.04)
    static let saffronLight = Color(red: 0.96, green: 0.65, blue: 0.14)
    static let herb = Color(red: 0.18, green: 0.49, blue: 0.24)
    static let chili = Color(red: 0.75, green: 0.22, blue: 0.17)
    static let cream = Color(red: 0.98, green: 0.96, blue: 0.93)
}

enum SharedData {
    static let appGroup = "group.com.smitthakkar.foooood"

    struct TonightPick: Codable {
        let title: String
        let channel: String?
        let minutes: Int?
        let videoID: String
        let date: Date
    }

    struct SoonItem: Codable, Hashable {
        let name: String
        let useBy: Date
    }

    static var tonight: TonightPick? {
        guard let data = UserDefaults(suiteName: appGroup)?.data(forKey: "tonight") else { return nil }
        return try? JSONDecoder().decode(TonightPick.self, from: data)
    }

    static var tonightPhoto: UIImage? {
        guard let folder = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: appGroup) else { return nil }
        return UIImage(contentsOfFile: folder.appending(path: "tonight.jpg").path())
    }

    static var soon: [SoonItem] {
        guard let data = UserDefaults(suiteName: appGroup)?.data(forKey: "soon") else { return [] }
        return (try? JSONDecoder().decode([SoonItem].self, from: data)) ?? []
    }
}

// MARK: Tonight's #1

struct TonightEntry: TimelineEntry {
    let date: Date
    let pick: SharedData.TonightPick?
    let photo: UIImage?
}

struct TonightProvider: TimelineProvider {
    func placeholder(in context: Context) -> TonightEntry {
        TonightEntry(date: .now, pick: .init(title: "Kashmiri Dum Aloo", channel: "Your Food Lab", minutes: 45, videoID: "", date: .now), photo: nil)
    }

    func getSnapshot(in context: Context, completion: @escaping (TonightEntry) -> Void) {
        completion(TonightEntry(date: .now, pick: SharedData.tonight ?? placeholder(in: context).pick, photo: SharedData.tonightPhoto))
    }

    func getTimeline(in context: Context, completion: @escaping (Timeline<TonightEntry>) -> Void) {
        // The app reloads this whenever Tonight changes; otherwise look again in a few hours.
        let entry = TonightEntry(date: .now, pick: SharedData.tonight, photo: SharedData.tonightPhoto)
        completion(Timeline(entries: [entry], policy: .after(.now.addingTimeInterval(4 * 3600))))
    }
}

struct TonightWidgetView: View {
    let entry: TonightEntry
    @Environment(\.widgetFamily) private var family

    var body: some View {
        if let pick = entry.pick {
            if family == .systemMedium {
                HStack(spacing: 12) {
                    photo
                        .frame(width: 130)
                        .clipShape(.rect(cornerRadius: 14))
                    details(pick)
                }
            } else {
                details(pick)
            }
        } else {
            VStack(alignment: .leading, spacing: 6) {
                Image(systemName: "fork.knife").foregroundStyle(Palette.saffron)
                Text("Open Foooood to see tonight's dinner.")
                    .font(.footnote)
            }
        }
    }

    @ViewBuilder
    private var photo: some View {
        if let image = entry.photo {
            Image(uiImage: image).resizable().scaledToFill()
        } else {
            Palette.saffronLight.opacity(0.3)
        }
    }

    private func details(_ pick: SharedData.TonightPick) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text("TONIGHT'S #1")
                .font(.caption2.weight(.bold))
                .tracking(1)
                .foregroundStyle(family == .systemSmall && entry.photo != nil ? .white.opacity(0.85) : Palette.saffron)
            Spacer(minLength: 0)
            Text(pick.title)
                .font(.system(.headline, design: .serif).weight(.bold))
                .lineLimit(3)
                .minimumScaleFactor(0.8)
            Text([pick.channel, pick.minutes.map { "\($0) min" }].compactMap { $0 }.joined(separator: " · "))
                .font(.caption)
                .lineLimit(1)
                .opacity(0.8)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
        .foregroundStyle(family == .systemSmall && entry.photo != nil ? .white : .primary)
    }
}

struct TonightWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "TonightWidget", provider: TonightProvider()) { entry in
            TonightWidgetView(entry: entry)
                .widgetURL(URL(string: "foooood://tonight"))
                .containerBackground(for: .widget) {
                    // Small: the dish photo fills it, darkened at the bottom for the title.
                    if let image = entry.photo {
                        ZStack {
                            Image(uiImage: image).resizable().scaledToFill()
                            LinearGradient(colors: [.clear, .black.opacity(0.75)], startPoint: .top, endPoint: .bottom)
                        }
                    } else {
                        Palette.cream
                    }
                }
        }
        .configurationDisplayName("Tonight's Dinner")
        .description("Tonight's #1 pick from your channels.")
        .supportedFamilies([.systemSmall, .systemMedium])
        .contentMarginsDisabled()
    }
}

// MARK: Use soon

struct SoonEntry: TimelineEntry {
    let date: Date
    let items: [SharedData.SoonItem]
}

struct SoonProvider: TimelineProvider {
    func placeholder(in context: Context) -> SoonEntry {
        SoonEntry(date: .now, items: [.init(name: "Spinach", useBy: .now), .init(name: "Avocado", useBy: .now.addingTimeInterval(86_400))])
    }

    func getSnapshot(in context: Context, completion: @escaping (SoonEntry) -> Void) {
        let items = SharedData.soon
        completion(SoonEntry(date: .now, items: items.isEmpty ? placeholder(in: context).items : items))
    }

    func getTimeline(in context: Context, completion: @escaping (Timeline<SoonEntry>) -> Void) {
        // One entry now and one each midnight for 3 days, so "days left" counts down on its own.
        let calendar = Calendar.current
        let items = SharedData.soon
        var entries = [SoonEntry(date: .now, items: items)]
        for day in 1...3 {
            if let midnight = calendar.date(byAdding: .day, value: day, to: calendar.startOfDay(for: .now)) {
                entries.append(SoonEntry(date: midnight, items: items))
            }
        }
        completion(Timeline(entries: entries, policy: .atEnd))
    }
}

private func daysLeft(_ item: SharedData.SoonItem, on date: Date) -> Int {
    let calendar = Calendar.current
    return calendar.dateComponents([.day], from: calendar.startOfDay(for: date), to: calendar.startOfDay(for: item.useBy)).day ?? 0
}

private func leftText(_ days: Int) -> String {
    switch days {
    case ..<0: "past"
    case 0: "today"
    case 1: "1 day"
    default: "\(days) days"
    }
}

struct UseSoonView: View {
    let entry: SoonEntry
    @Environment(\.widgetFamily) private var family

    private var soonest: [SharedData.SoonItem] {
        entry.items.filter { daysLeft($0, on: entry.date) >= -1 }
    }

    var body: some View {
        switch family {
        case .accessoryInline:
            if let first = soonest.first {
                Text("Use \(first.name) \(daysLeft(first, on: entry.date) <= 0 ? "today" : "in " + leftText(daysLeft(first, on: entry.date)))")
            } else {
                Text("Nothing to use up")
            }
        case .accessoryRectangular:
            VStack(alignment: .leading, spacing: 1) {
                Text("Use soon").font(.headline)
                ForEach(soonest.prefix(2), id: \.self) { item in
                    Text("\(item.name) · \(leftText(daysLeft(item, on: entry.date)))").lineLimit(1)
                }
                if soonest.isEmpty { Text("All fresh").foregroundStyle(.secondary) }
            }
        default:
            VStack(alignment: .leading, spacing: 6) {
                Label("USE SOON", systemImage: "clock.badge.exclamationmark")
                    .font(.caption2.weight(.bold))
                    .foregroundStyle(Palette.chili)
                if soonest.isEmpty {
                    Spacer()
                    Text("Everything at home is fresh.").font(.footnote).foregroundStyle(.secondary)
                    Spacer()
                } else {
                    ForEach(soonest.prefix(family == .systemSmall ? 3 : 4), id: \.self) { item in
                        let days = daysLeft(item, on: entry.date)
                        HStack {
                            Text(item.name).font(.subheadline.weight(.semibold)).lineLimit(1)
                            Spacer(minLength: 4)
                            Text(leftText(days))
                                .font(.caption.weight(.bold))
                                .foregroundStyle(days <= 0 ? Palette.chili : days <= 2 ? Palette.saffron : Palette.herb)
                        }
                    }
                    Spacer(minLength: 0)
                }
            }
        }
    }
}

struct UseSoonWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "UseSoonWidget", provider: SoonProvider()) { entry in
            UseSoonView(entry: entry)
                .widgetURL(URL(string: "foooood://home"))
                .containerBackground(for: .widget) { Palette.cream }
        }
        .configurationDisplayName("Use Soon")
        .description("What at home goes bad first.")
        .supportedFamilies([.systemSmall, .systemMedium, .accessoryRectangular, .accessoryInline])
    }
}
