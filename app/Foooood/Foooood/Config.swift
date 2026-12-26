//
//  Config.swift
//  Foooood
//

import Foundation

enum AppConfig {
    /// Foooood's Cloudflare Worker. Public and read-only: no API keys live in the app.
    static let apiBaseURL = URL(string: "https://foooood-api.smitthakkar.workers.dev")!
    /// The TestFlight link invited people install from (set once Apple approves the developer account).
    /// Nil: the invite message says the link comes separately.
    static let installURL: URL? = URL(string: "https://testflight.apple.com/join/sAeP8Xhs") // TestFlight public link (external group)
}
