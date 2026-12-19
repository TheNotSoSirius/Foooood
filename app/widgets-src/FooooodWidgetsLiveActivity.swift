//
//  FooooodWidgetsLiveActivity.swift
//  FooooodWidgets
//
//  A cook-mode timer on the Lock Screen and in the Dynamic Island. The countdown runs on its own (no updates
//  needed); the app ends the activity when the timer is stopped.
//

import ActivityKit
import SwiftUI
import WidgetKit

/// Same shape as the app's copy in WidgetBridge.swift.
struct CookTimerAttributes: ActivityAttributes {
    struct ContentState: Codable, Hashable {
        var label: String
        var ends: Date
    }

    var dish: String
}

struct CookTimerLiveActivity: Widget {
    var body: some WidgetConfiguration {
        ActivityConfiguration(for: CookTimerAttributes.self) { context in
            // Lock Screen
            HStack(spacing: 14) {
                Image(systemName: "timer")
                    .font(.title)
                    .foregroundStyle(Palette.saffronLight)
                VStack(alignment: .leading, spacing: 2) {
                    Text(context.attributes.dish)
                        .font(.system(.headline, design: .serif).weight(.bold))
                        .lineLimit(1)
                    Text(context.state.label)
                        .font(.subheadline)
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                }
                Spacer()
                countdown(context.state.ends)
                    .font(.system(.title, design: .rounded).weight(.bold))
            }
            .padding(16)
            .activityBackgroundTint(Color.black.opacity(0.75))
            .activitySystemActionForegroundColor(.white)
            .foregroundStyle(.white)
        } dynamicIsland: { context in
            DynamicIsland {
                DynamicIslandExpandedRegion(.leading) {
                    Label(context.attributes.dish, systemImage: "timer")
                        .font(.headline)
                        .lineLimit(1)
                        .foregroundStyle(Palette.saffronLight)
                }
                DynamicIslandExpandedRegion(.trailing) {
                    countdown(context.state.ends)
                        .font(.title2.weight(.bold))
                }
                DynamicIslandExpandedRegion(.bottom) {
                    Text(context.state.label).font(.subheadline).foregroundStyle(.secondary)
                }
            } compactLeading: {
                Image(systemName: "timer").foregroundStyle(Palette.saffronLight)
            } compactTrailing: {
                countdown(context.state.ends)
                    .frame(maxWidth: 52)
            } minimal: {
                Image(systemName: "timer").foregroundStyle(Palette.saffronLight)
            }
            .widgetURL(URL(string: "foooood://tonight"))
        }
    }

    private func countdown(_ ends: Date) -> some View {
        Text(timerInterval: Date.now...max(Date.now, ends), countsDown: true)
            .monospacedDigit()
            .multilineTextAlignment(.trailing)
    }
}
