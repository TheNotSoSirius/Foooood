//
//  TonightView.swift
//  Foooood
//
//  Recent videos from the approved channels. Recipes (M3) and the top-3 picks (M4) come later.
//

import SwiftUI

struct TonightView: View {
    let api: APIClient
    @State private var phase: LoadPhase<[FeedVideo]>

    init(api: APIClient, initialPhase: LoadPhase<[FeedVideo]> = .idle) {
        self.api = api
        _phase = State(initialValue: initialPhase)
    }

    var body: some View {
        NavigationStack {
            content
                .navigationTitle("Tonight")
                .toolbar {
                    ToolbarItem(placement: .primaryAction) {
                        Button("Refresh", systemImage: "arrow.clockwise") {
                            Task { await load() }
                        }
                        .disabled(isLoading)
                    }
                }
        }
        .task {
            if case .idle = phase { await load() }
        }
    }

    @ViewBuilder
    private var content: some View {
        switch phase {
        case .idle, .loading:
            ProgressView("Finding dinner ideas…")
                .frame(maxWidth: .infinity, maxHeight: .infinity)
        case .failed(let message):
            ContentUnavailableView {
                Label("Couldn't Load Tonight", systemImage: "wifi.exclamationmark")
            } description: {
                Text(message)
            } actions: {
                Button("Try Again") { Task { await load() } }
                    .buttonStyle(.borderedProminent)
            }
        case .loaded(let videos) where videos.isEmpty:
            ContentUnavailableView(
                "No New Videos",
                systemImage: "fork.knife",
                description: Text("Your channels haven't posted a recipe video in the last 60 days.")
            )
        case .loaded(let videos):
            List {
                Section {
                    ForEach(videos) { VideoRow(video: $0) }
                } footer: {
                    Text("Latest from your \(Set(videos.map(\.channel.id)).count) channels. Recipes and tonight's top 3 picks are coming next.")
                }
            }
            .refreshable { await load() }
        }
    }

    private var isLoading: Bool {
        if case .loading = phase { true } else { false }
    }

    private func load() async {
        let previous = phase
        if case .loaded = previous {} else { phase = .loading }
        do {
            phase = .loaded(try await api.tonight().results)
        } catch let error where error.isCancellation {
            phase = previous
        } catch {
            // Keep showing the last good list if a refresh fails.
            if case .loaded = previous { phase = previous } else { phase = .failed(error.localizedDescription) }
        }
    }
}

#Preview("Loaded") {
    TonightView(api: APIClient(), initialPhase: .loaded(FeedVideo.samples))
}

#Preview("Empty") {
    TonightView(api: APIClient(), initialPhase: .loaded([]))
}

#Preview("Error") {
    TonightView(api: APIClient(), initialPhase: .failed("The Internet connection appears to be offline."))
}

#Preview("Loading") {
    TonightView(api: APIClient(), initialPhase: .loading)
}
