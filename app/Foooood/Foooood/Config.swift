//
//  Config.swift
//  Foooood
//

import Foundation

enum AppConfig {
    /// Foooood's Cloudflare Worker. Public and read-only: no API keys live in the app.
    static let apiBaseURL = URL(string: "https://foooood-api.smitthakkar.workers.dev")!
}
