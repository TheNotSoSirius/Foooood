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
    /// The top channel's videos come first, then the other favorites', then the rest.
    /// `avoid`: videos shown as Top 3 picks on earlier days, so they aren't picked again this week.
    func tonight(
        limit: Int = 30,
        topChannel: String? = nil,
        favorites: [String] = [],
        avoid: [String] = [],
        preferences: [URLQueryItem] = [],
        morePicks: Int = 0,
        fresh: Bool = false,
        picks: Int = 3
    ) async throws -> TonightResponse {
        var query = [URLQueryItem(name: "limit", value: String(limit))] + preferences
        // Refresh: the server re-reads channels checked more than 15 minutes ago (normally every 6 hours).
        if fresh { query.append(URLQueryItem(name: "fresh", value: "1")) }
        // How many Top picks (the server allows up to 10).
        if picks != 3 { query.append(URLQueryItem(name: "picks", value: String(picks))) }
        // After the Top 3, this many more top dinners from the favorite channels.
        if morePicks > 0 { query.append(URLQueryItem(name: "more", value: String(morePicks))) }
        if let topChannel { query.append(URLQueryItem(name: "top", value: topChannel)) }
        if !avoid.isEmpty { query.append(URLQueryItem(name: "avoid", value: avoid.joined(separator: ","))) }
        if !favorites.isEmpty {
            query.append(URLQueryItem(name: "favorites", value: favorites.joined(separator: ",")))
        }
        return try await get("v1/tonight", query)
    }

    /// One video's recipe. The server reads it with Claude first if it hasn't yet (takes a few seconds).
    func recipe(videoID: String) async throws -> FeedVideo {
        let response: RecipeResponse = try await get("v1/recipes/\(videoID)", [])
        return response.video
    }

    /// The owner's channels (approved list).
    func channels() async throws -> [ChannelInfo] {
        let response: ChannelsResponse = try await get("v1/channels", [])
        return response.channels.filter { $0.approved == 1 && $0.enabled == 1 }
    }

    /// YouTube search for a dish or ingredient. The top channel and favorites are also searched
    /// individually so their matches are always included. Repeats within 24 hours are free.
    func search(
        _ text: String,
        topChannel: String? = nil,
        favorites: [String] = [],
        preferences: [URLQueryItem] = [],
        limit: Int = 20
    ) async throws -> SearchResponse {
        var query = [
            URLQueryItem(name: "q", value: text),
            URLQueryItem(name: "limit", value: String(limit)),
        ] + preferences
        if let topChannel { query.append(URLQueryItem(name: "top", value: topChannel)) }
        if !favorites.isEmpty {
            query.append(URLQueryItem(name: "favorites", value: favorites.joined(separator: ",")))
        }
        return try await get("v1/search", query)
    }

    /// Phase 3 / S2: store products matching each shopping-list item, cheapest first.
    /// The items also join the price collector's watch list.
    func match(_ items: [MatchRequestItem]) async throws -> MatchResponse {
        try await post("v1/match", MatchBody(items: items))
    }

    /// "Not This" (verdict "no") or "Yes, This" ("yes") for one product: overrides the server's own check.
    func matchFeedback(itemKey: String, candKey: String, verdict: String) async throws {
        let _: FeedbackReply = try await post("v1/match/feedback", FeedbackBody(itemKey: itemKey, candKey: candKey, verdict: verdict))
    }

    /// Phase 3 / S4: what to buy where, for the cheapest total (extra stores only if they save more than `threshold`).
    func plan(_ items: [PlanRequestItem], threshold: Double) async throws -> PlanResponse {
        try await post("v1/plan", PlanBody(items: items, threshold: threshold))
    }

    /// Round 3: read a receipt photo (slices of one receipt, top to bottom). Prices at known stores are kept.
    func receipt(_ images: [ReceiptImage]) async throws -> ReceiptResponse {
        try await post("v1/receipt", ReceiptBody(images: images))
    }

    /// Inventory: how many days each item stays good after buying (suggested once per item, then remembered).
    func shelfLife(_ items: [MatchRequestItem]) async throws -> ShelfLifeResponse {
        try await post("v1/shelf-life", MatchBody(items: items))
    }

    /// Update Prices: ask the always-on Mac's browser to read Jewel's and Walmart's fruits & vegetables.
    func requestPriceRefresh() async throws -> PriceRefreshStatus {
        try await post("v1/price-refresh", EmptyBody())
    }

    /// Update Prices: each store's latest refresh (queued, reading, done, stopped) and when prices last came in.
    func priceRefreshStatus() async throws -> PriceRefreshStatus {
        try await get("v1/price-refresh", [])
    }

    private struct EmptyBody: Encodable {}

    /// Big vegetarian-friendly channels to add, most subscribers first. Nothing is fetched from them until Subscribe.
    func suggestedChannels() async throws -> [SuggestedChannel] {
        let response: SuggestedChannelsResponse = try await get("v1/channels/suggested", [])
        return response.channels
    }

    /// The channel list's search bar: "@handle" looks one channel up; a name searches YouTube (20 a day, kept a day).
    func findChannels(_ query: String) async throws -> FindChannelsResponse {
        try await get("v1/channels/find", [URLQueryItem(name: "q", value: query)])
    }

    private struct ChannelBody: Encodable { let id: String }
    private struct OkResponse: Decodable { let ok: Bool }

    /// Subscribe to a suggested channel: Tonight reads its uploads on the next load.
    func subscribe(channelID: String) async throws {
        let _: OkResponse = try await post("v1/channels/subscribe", ChannelBody(id: channelID))
    }

    /// A channel added from the suggestions goes back to being a suggestion.
    func unsubscribe(channelID: String) async throws {
        let _: OkResponse = try await post("v1/channels/unsubscribe", ChannelBody(id: channelID))
    }

    /// Shopping tab: every product with a current price at every store, plus running flyer deals.
    func catalog() async throws -> CatalogResponse {
        try await get("v1/catalog", [])
    }
    private struct PlanBody: Encodable { let items: [PlanRequestItem]; let threshold: Double }
    private struct MatchBody: Encodable { let items: [MatchRequestItem] }
    private struct ReceiptBody: Encodable { let images: [ReceiptImage] }
    private struct FeedbackBody: Encodable { let itemKey: String; let candKey: String; let verdict: String }
    private struct FeedbackReply: Decodable { let ok: Bool }

    private struct ErrorBody: Decodable {
        let error: String
        let message: String?
    }

    // MARK: Sync between devices (the token comes from the sync key; payloads are encrypted on the device)

    func syncPull(token: String, since: Int) async throws -> SyncPullResponse {
        var url = baseURL.appending(path: "v1/sync/pull")
        url.append(queryItems: [URLQueryItem(name: "since", value: String(since))])
        var request = URLRequest(url: url)
        request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        Self.addDevice(&request)
        let (data, response) = try await session.data(for: request)
        return try decode(data, response)
    }

    func syncPush(token: String, changes: [SyncChange]) async throws -> SyncPushResponse {
        var request = URLRequest(url: baseURL.appending(path: "v1/sync/push"))
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        Self.addDevice(&request)
        let encoder = JSONEncoder()
        encoder.keyEncodingStrategy = .convertToSnakeCase
        request.httpBody = try encoder.encode(SyncPushBody(changes: changes))
        let (data, response) = try await session.data(for: request)
        return try decode(data, response)
    }

    private struct SyncPushBody: Encodable { let changes: [SyncChange] }

    private func get<T: Decodable>(_ path: String, _ query: [URLQueryItem]) async throws -> T {
        var url = baseURL.appending(path: path)
        if !query.isEmpty { url.append(queryItems: query) }
        var request = URLRequest(url: url)
        Self.addDevice(&request)
        let (data, response) = try await session.data(for: request)
        return try decode(data, response)
    }

    /// Households (Phase 5): every app call says which device (and so which household) is asking.
    private static func addDevice(_ request: inout URLRequest) {
        if let key = DeviceKey.forRequests { request.setValue(key, forHTTPHeaderField: "X-Foooood-Device") }
    }

    private func post<B: Encodable, T: Decodable>(_ path: String, _ body: B) async throws -> T {
        var request = URLRequest(url: baseURL.appending(path: path))
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        let encoder = JSONEncoder()
        encoder.keyEncodingStrategy = .convertToSnakeCase
        request.httpBody = try encoder.encode(body)
        Self.addDevice(&request)
        let (data, response) = try await session.data(for: request)
        return try decode(data, response)
    }

    // MARK: Households

    func householdJoin(_ body: HouseholdJoinBody) async throws -> HouseholdJoinResponse { try await post("v1/household/join", body) }
    func householdDeviceRequest(_ body: DeviceRequestBody) async throws -> DeviceRequestResponse {
        try await post("v1/household/device-request", body)
    }
    func householdRequestStatus(_ body: RequestStatusBody) async throws -> RequestStatusResponse {
        try await post("v1/household/device-request/status", body)
    }
    func householdInfo() async throws -> HouseholdInfo { try await get("v1/household", []) }
    /// The owner view (the owner's main device only): today's use, households, last 7 days, Claude cost.
    func ownerUsage() async throws -> OwnerUsage { try await get("v1/household/usage", []) }
    func householdDeviceCode() async throws -> CodeResponse { try await post("v1/household/device-code", EmptyBody()) }
    func householdInvite() async throws -> CodeResponse { try await post("v1/household/invite", EmptyBody()) }
    func householdApprove(_ body: ApproveBody) async throws { let _: OkResponse = try await post("v1/household/approve", body) }
    func householdPost<B: Encodable>(_ path: String, _ body: B) async throws { let _: OkResponse = try await post(path, body) }

    /// Households: this device was removed (or its household deleted) → back to the welcome screen;
    /// the household was paused → the paused screen.
    private static func notice(_ code: String) {
        switch code {
        case "device_unknown":
            Task { @MainActor in if HouseholdStore.shared.household != nil { HouseholdStore.shared.forget() } }
        case "household_paused":
            Task { @MainActor in HouseholdStore.shared.paused = true }
        default:
            break
        }
    }

    private func decode<T: Decodable>(_ data: Data, _ response: URLResponse) throws -> T {
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0

        let decoder = JSONDecoder()
        decoder.keyDecodingStrategy = .convertFromSnakeCase
        decoder.dateDecodingStrategy = .iso8601

        guard (200..<300).contains(status) else {
            if let body = try? decoder.decode(ErrorBody.self, from: data) {
                Self.notice(body.error)
                if let message = body.message { throw APIError.server(message: message) }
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

struct SyncChange: Encodable, Sendable {
    let kind: String
    let id: String
    let updatedAt: Int64
    let deleted: Bool
    let payload: String?
}

struct SyncPullResponse: Decodable, Sendable {
    struct Record: Decodable, Sendable {
        let kind: String
        let id: String
        let updatedAt: Int64
        let deleted: Bool
        let payload: String?
        let seq: Int
    }
    let records: [Record]
    let seq: Int
    let more: Bool
}

struct SyncPushResponse: Decodable, Sendable {
    let seq: Int
    let accepted: Int
}

struct ReceiptImage: Encodable, Sendable {
    let mediaType: String
    /// Base64 JPEG.
    let data: String
}

struct ReceiptResponse: Decodable, Sendable {
    struct Item: Decodable, Hashable, Sendable {
        let name: String
        /// Shopping-list style name: "spinach", "toor dal".
        let key: String
        let sizeText: String?
        let quantity: Double
        /// Paid for the whole line, after discounts.
        let price: Double
        let food: Bool
    }
    /// aldi | patel | jewel | walmart | costco | woodmans | other
    let store: String
    let storeName: String
    /// YYYY-MM-DD
    let date: String?
    let total: Double?
    let items: [Item]
    /// How many lines were kept as prices for Where to Buy.
    let saved: Int
}

struct ShelfLifeResponse: Decodable, Sendable {
    struct Item: Decodable, Sendable {
        let key: String
        let days: Int
        let storage: String
        let tip: String?
        /// Store section ("produce", "spices"…); nil from an older server.
        var section: String? = nil
    }
    let items: [Item]
    let capped: Bool
}
