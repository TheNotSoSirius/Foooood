//
//  PriceRefresh.swift
//  Foooood
//
//  "Update Prices" (2026-12-20; in the Shopping tab since 12-21): tapping the button asks our server for a Jewel-Osco + Walmart
//  fruits & vegetables read. Our Chrome extension on the owner's always-on Mac picks it up within a minute, reads
//  the pages in his own browser and sends the prices back. Here: the button, the status line, and polling while
//  a read is in progress. Nothing runs on a timer: a read only starts from a tap.
//

import Foundation
import SwiftUI

struct PriceRefreshStatus: Decodable {
    struct Latest: Decodable {
        let id: String
        let status: String          // queued | running | ok | blocked | error | expired
        let requestedAt: String
        let finishedAt: String?
        let accepted: Int?
        let pages: Int?
        let error: String?
    }
    struct Store: Decodable, Identifiable {
        let storeId: String
        let latest: Latest?
        let lastOkAt: String?
        let lastOkPrices: Int?
        let leftToday: Int
        let updatedToday: Bool?
        var id: String { storeId }
    }
    struct Refresh: Decodable {
        let storeId: String
        let status: String          // queued | running | done_today | limit
        let message: String?
    }
    let stores: [Store]
    let refreshes: [Refresh]?
}

@MainActor @Observable
final class PriceUpdater {
    static let shared = PriceUpdater()

    private(set) var stores: [PriceRefreshStatus.Store] = []
    private(set) var message: String?
    /// Goes up each time a store's new prices are saved, so the list reloads its prices.
    private(set) var savedCount = 0
    private var polling: Task<Void, Never>?
    private let api = APIClient()

    var isWorking: Bool { stores.contains { ["queued", "running"].contains($0.latest?.status ?? "") } }
    /// Both stores already have today's prices: nothing to read until tomorrow.
    var allUpdatedToday: Bool { !stores.isEmpty && stores.allSatisfy { $0.updatedToday == true } }

    func load() async {
        guard let status = try? await api.priceRefreshStatus() else { return }
        apply(status)
        if isWorking { poll() }
    }

    func request() async {
        message = nil
        do {
            let status = try await api.requestPriceRefresh()
            apply(status)
            let done = status.refreshes?.filter { $0.status == "done_today" }.map { Self.name($0.storeId) } ?? []
            let limited = status.refreshes?.filter { $0.status == "limit" }.map { Self.name($0.storeId) } ?? []
            var notes: [String] = []
            if !done.isEmpty { notes.append("\(done.joined(separator: " and ")) already updated today.") }
            if !limited.isEmpty { notes.append("\(limited.joined(separator: " and ")) already tried twice today; try again tomorrow.") }
            message = notes.isEmpty ? nil : notes.joined(separator: " ")
            if isWorking { poll() }
        } catch {
            if !error.isCancellation { message = "Couldn't ask for an update: \(error.localizedDescription)" }
        }
    }

    private var knownOK: Set<String> = []
    private var loadedOnce = false

    private func apply(_ status: PriceRefreshStatus) {
        stores = status.stores
        let ok = Set(stores.compactMap { $0.latest?.status == "ok" ? $0.latest?.id : nil })
        if loadedOnce && !ok.subtracting(knownOK).isEmpty { savedCount += 1 } // new prices came in while we watched
        knownOK.formUnion(ok)
        loadedOnce = true
    }

    /// While a read is queued or running: check every 5 s (a store takes a few minutes), for at most 30 minutes.
    private func poll() {
        guard polling == nil else { return }
        polling = Task { [weak self] in
            for _ in 0..<360 {
                try? await Task.sleep(for: .seconds(5))
                guard let self, !Task.isCancelled else { return }
                if let status = try? await self.api.priceRefreshStatus() { self.apply(status) }
                if !self.isWorking { break }
            }
            self?.polling = nil
        }
    }

    static func name(_ id: String) -> String { id == "jewel" ? "Jewel" : id == "walmart" ? "Walmart" : id.capitalized }

    /// Both stores have today's prices: the button's green dot.
    var freshToday: Bool { allUpdatedToday }
    /// A store stopped (robot check, error): the button's red dot.
    var hasProblem: Bool { stores.contains { Self.line($0).problem } }

    /// The button's hover text: one line per store, plus any message ("Walmart already updated today.").
    var summary: String {
        var lines = ["Jewel & Walmart produce prices"]
        lines += stores.map { "\(Self.name($0.storeId)): \(Self.line($0).text)" }
        if stores.isEmpty { lines.append("Not updated yet.") }
        if let message { lines.append(message) }
        #if os(macOS)
        if !isWorking && !allUpdatedToday { lines.append("Click to read today's prices on your Mac.") }
        #endif
        return lines.joined(separator: "\n")
    }

    /// The status lines on their own (iPhone menu): "Jewel: 312 prices · today 7:12 PM", any message.
    var statusLines: [String] {
        var lines = stores.map { "\(Self.name($0.storeId)): \(Self.line($0).text)" }
        if stores.isEmpty { lines.append("Not updated yet.") }
        if let message { lines.append(message) }
        return lines
    }

    /// One store's line: "reading…", "waiting for the Mac…", "312 prices · today 7:12 PM", or why it stopped.
    static func line(_ s: PriceRefreshStatus.Store) -> (text: String, problem: Bool) {
        switch s.latest?.status {
        case "queued": return ("waiting for the Mac…", false)
        case "running": return ("reading prices…", false)
        case "blocked": return ("needs you: \(s.latest?.error ?? "the site showed a check"). Open the site on the Mac and check.", true)
        case "error", "expired":
            let why = s.latest?.error ?? "something went wrong"
            return (s.lastOkAt.map { "didn't update (\(why)); last \(when($0))" } ?? "didn't update: \(why)", true)
        default:
            guard let ok = s.lastOkAt else { return ("not updated yet", false) }
            return ("\(s.lastOkPrices ?? 0) prices · \(when(ok))", false)
        }
    }

    private static func when(_ iso: String) -> String {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        guard let date = f.date(from: iso) ?? ISO8601DateFormatter().date(from: iso) else { return "" }
        let time = date.formatted(date: .omitted, time: .shortened)
        if Calendar.current.isDateInToday(date) { return "today \(time)" }
        if Calendar.current.isDateInYesterday(date) { return "yesterday \(time)" }
        return date.formatted(.dateTime.month(.abbreviated).day()) + " \(time)"
    }
}

/// The toolbar button: arrows when idle, a spinner while the Mac is reading.
/// The toolbar button. Hover shows each store's status (the old status card); a green dot means both stores have
/// today's prices, a red dot that a store stopped. Never disabled, so the hover text always shows (a tap when both
/// are done just says so: the server skips stores already updated today).
struct UpdatePricesButton: View {
    private var updater: PriceUpdater { .shared }

    var body: some View {
        Button {
            Task { await updater.request() }
        } label: {
            if updater.isWorking {
                ProgressView().controlSize(.small)
            } else {
                Label("Update Prices", systemImage: "arrow.triangle.2.circlepath")
                    .overlay(alignment: .topTrailing) { StatusDot() }
            }
        }
        .help(updater.summary)
        .accessibilityLabel(updater.isWorking ? "Updating prices" : "Update Prices")
        .accessibilityValue(updater.summary)
    }
}

/// Green: both stores fetched today. Red: a store stopped. Nothing otherwise.
struct StatusDot: View {
    private var updater: PriceUpdater { .shared }

    var body: some View {
        if updater.hasProblem || updater.freshToday {
            Circle()
                .fill(updater.hasProblem ? Theme.chili : Color.green)
                .frame(width: 8, height: 8)
                .overlay(Circle().strokeBorder(.background, lineWidth: 1.5))
                .offset(x: 4, y: -3)
                .accessibilityHidden(true)
        }
    }
}
