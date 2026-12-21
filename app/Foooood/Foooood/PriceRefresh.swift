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
            }
        }
        .disabled(updater.isWorking || updater.allUpdatedToday)
        .help(updater.allUpdatedToday ? "Jewel-Osco and Walmart are already updated today"
                                      : "Read today's Jewel-Osco and Walmart fruit & vegetable prices on your Mac")
        .accessibilityLabel(updater.isWorking ? "Updating prices" : "Update Prices")
    }
}

/// Status at the top of the Shopping tab: one line per store, shown once there's something to say.
struct PriceUpdateStatus: View {
    /// Shopping tab: shown as a small card on the page.
    var card = false
    private var updater: PriceUpdater { .shared }

    var body: some View {
        if !updater.stores.isEmpty || updater.message != nil {
            VStack(alignment: .leading, spacing: 4) {
                Label("Jewel & Walmart produce prices", systemImage: "arrow.triangle.2.circlepath")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(.secondary)
                ForEach(updater.stores) { store in
                    let line = PriceUpdater.line(store)
                    HStack(alignment: .firstTextBaseline, spacing: 6) {
                        StoreBadge(storeId: store.storeId, name: PriceUpdater.name(store.storeId))
                        Text(line.text)
                            .font(.caption)
                            .foregroundStyle(line.problem ? AnyShapeStyle(Theme.chili) : AnyShapeStyle(.secondary))
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }
                if let message = updater.message {
                    Text(message).font(.caption).foregroundStyle(Theme.chili)
                }
            }
            .padding(.vertical, card ? 10 : 2)
            .padding(.horizontal, card ? 14 : 0)
            .frame(maxWidth: card ? .infinity : nil, alignment: .leading)
            .background(card ? AnyShapeStyle(Theme.card) : AnyShapeStyle(.clear), in: .rect(cornerRadius: 12))
        }
    }
}
