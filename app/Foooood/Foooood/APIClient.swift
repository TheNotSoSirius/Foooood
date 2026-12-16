//
//  APIClient.swift
//  Foooood
//
//  Talks to the Foooood Worker. The Worker holds the YouTube and Claude keys; the app never does.
//

import Foundation

enum APIError: LocalizedError {
    /// The Worker explained what went wrong (for example, today's searches are used up).
    case server(message: String)
    case badStatus(Int)

    var errorDescription: String? {
        switch self {
        case .server(let message): message
        case .badStatus(let code): "Foooood's server had a problem (\(code)). Try again in a moment."
        }
    }
}

struct APIClient: Sendable {
    var baseURL: URL = AppConfig.apiBaseURL
    var session: URLSession = .shared

    /// Recent videos from the approved channels.
    /// Favorite channels' videos come first.
    func tonight(limit: Int = 30, favorites: [String] = []) async throws -> TonightResponse {
        var query = [URLQueryItem(name: "limit", value: String(limit))]
        if !favorites.isEmpty {
            query.append(URLQueryItem(name: "favorites", value: favorites.joined(separator: ",")))
        }
        return try await get("v1/tonight", query)
    }

    /// The owner's channels (approved list).
    func channels() async throws -> [ChannelInfo] {
        let response: ChannelsResponse = try await get("v1/channels", [])
        return response.channels.filter { $0.approved == 1 && $0.enabled == 1 }
    }

    /// YouTube search for a dish or ingredient. Each new query uses one of the day's searches.
    func search(_ text: String, limit: Int = 20) async throws -> SearchResponse {
        try await get("v1/search", [
            URLQueryItem(name: "q", value: text),
            URLQueryItem(name: "limit", value: String(limit)),
        ])
    }

    private struct ErrorBody: Decodable {
        let error: String
        let message: String?
    }

    private func get<T: Decodable>(_ path: String, _ query: [URLQueryItem]) async throws -> T {
        var url = baseURL.appending(path: path)
        url.append(queryItems: query)
        let (data, response) = try await session.data(from: url)
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0

        let decoder = JSONDecoder()
        decoder.keyDecodingStrategy = .convertFromSnakeCase
        decoder.dateDecodingStrategy = .iso8601

        guard (200..<300).contains(status) else {
            if let body = try? decoder.decode(ErrorBody.self, from: data), let message = body.message {
                throw APIError.server(message: message)
            }
            throw APIError.badStatus(status)
        }
        return try decoder.decode(T.self, from: data)
    }
}

extension Error {
    /// True for errors caused by leaving a screen or pulling to refresh again, which shouldn't be shown.
    var isCancellation: Bool {
        self is CancellationError || (self as? URLError)?.code == .cancelled
    }
}
