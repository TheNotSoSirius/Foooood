//
//  FooooodWidgetsBundle.swift
//  FooooodWidgets
//
//  Foooood's widgets: Tonight's #1 dinner, what to use soon, and the cook-mode timer Live Activity.
//

import SwiftUI
import WidgetKit

@main
struct FooooodWidgetsBundle: WidgetBundle {
    var body: some Widget {
        TonightWidget()
        UseSoonWidget()
        CookTimerLiveActivity()
    }
}
