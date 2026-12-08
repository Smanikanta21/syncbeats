import Foundation
import Observation

enum EntryPhase { case launch, introduction, authentication, verification, restoring, restoreFailed, signedIn }
enum AccountPage: String { case profile, settings }

enum AccountMode: String, CaseIterable { case login, signup, forgot, reset }

struct RoomCredentials: Equatable {
    let roomID: String
    let userID: String
    let displayName: String
    let token: String
    let baseURL: URL
    let deviceID: String
}

@MainActor @Observable
final class AppModel {
    var phase: EntryPhase = .launch
    var accountPage: AccountPage?
    var workspaceSection: NativeLibrarySection = .home
    var accountMode: AccountMode = .login
    var account: Account?
    var roomID: String?
    private(set) var personalRoomID: String?
    var errorMessage: String?
    var notice: String?
    var email = ""
    var isWorking = false
    private(set) var googleSignInStatus: String?
    var isLoadingRoom = false
    var appearance: String { didSet { preferences.set(appearance, forKey: "native.appearance") } }
    var notchEnabled: Bool { didSet { preferences.set(notchEnabled, forKey: "native.notchEnabled") } }
    var roomCredentials: RoomCredentials? {
        guard let roomID, let account, let token else { return nil }
        return RoomCredentials(roomID: roomID, userID: account.id, displayName: account.name,
                               token: token, baseURL: api.baseURL, deviceID: api.deviceID)
    }
    var libraryCredentials: RoomCredentials? {
        guard let account, let token else { return nil }
        return RoomCredentials(roomID: roomID ?? "", userID: account.id, displayName: account.name,
                               token: token, baseURL: api.baseURL, deviceID: api.deviceID)
    }

    private let preferences: UserDefaults
    private let api: AuthAPI
    private let store: any SessionPersisting
    private let google = GoogleSignIn()
    private var token: String?
    private var didStart = false
    private var launchFinished = false
    private var restorationFinished = false
    private var restorationError: Error?

    init(api: AuthAPI? = nil, store: (any SessionPersisting)? = nil, preferences: UserDefaults = .standard) {
        self.preferences = preferences
        let deviceID = preferences.string(forKey: "native.deviceID") ?? UUID().uuidString
        preferences.set(deviceID, forKey: "native.deviceID")
        let api = api ?? AuthAPI(deviceID: deviceID)
        self.api = api
        self.store = store ?? KeychainSessionStore(service: "SyncBeats.Native.Auth." + (api.baseURL.host ?? "production"))
        self.appearance = preferences.string(forKey: "native.appearance") ?? "dark"
        self.notchEnabled = preferences.object(forKey: "native.notchEnabled") as? Bool ?? true
    }

    func start() async {
        guard !didStart else { return }
        didStart = true
        NativeDiagnostics.started(endpoint: api.baseURL)
        await restoreSession()
    }

    func finishLaunch() {
        launchFinished = true
        routeAfterLaunch()
    }

    private func routeAfterLaunch() {
        guard launchFinished else { return }
        if !restorationFinished { phase = .restoring }
        else if restorationError != nil { phase = .restoreFailed }
        else if account != nil { phase = .signedIn }
        else { phase = preferences.bool(forKey: "native.introductionComplete") ? .authentication : .introduction }
    }

    func restoreSession() async {
        restorationFinished = false
        restorationError = nil
        if launchFinished { phase = .restoring }
        do {
            if let saved = try store.read() {
                token = saved
                do { try accept(try await api.me(token: saved)) }
                catch let failure as AuthFailure where failure.invalidatesSession {
                    try store.clear()
                    token = nil
                    account = nil
                }
            }
        } catch {
            NativeDiagnostics.failure("Auth", "Restore session", error: error)
            restorationError = error
            errorMessage = Self.message(for: error)
        }
        restorationFinished = true
        routeAfterLaunch()
        if account != nil { await loadRoom() }
    }

    func enterAccount(_ mode: AccountMode = .login) {
        preferences.set(true, forKey: "native.introductionComplete")
        accountMode = mode
        errorMessage = nil
        notice = nil
        phase = .authentication
    }

    func showIntroduction() { errorMessage = nil; phase = .introduction }

    static func normalizedEmail(_ raw: String) throws -> String {
        let email = raw.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        guard email.count <= 254, email.range(of: "^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$", options: .regularExpression) != nil else {
            throw AuthFailure.invalidInput("Enter a valid email address.")
        }
        return email
    }

    func submit(name: String, email rawEmail: String, password: String, otp: String = "") async -> Bool {
        guard !isWorking else { return false }
        isWorking = true
        errorMessage = nil
        notice = nil
        defer { isWorking = false }
        do {
            email = try Self.normalizedEmail(rawEmail)
            switch accountMode {
            case .login:
                guard !password.isEmpty, password.count <= 128 else { throw AuthFailure.invalidInput("Enter your password.") }
                try accept(try await api.login(email: email, password: password))
                phase = .signedIn
                await loadRoom()
            case .signup:
                let name = name.trimmingCharacters(in: .whitespacesAndNewlines)
                guard !name.isEmpty, name.count <= 100 else { throw AuthFailure.invalidInput("Enter your name (up to 100 characters).") }
                try Self.validatePassword(password)
                try await api.register(name: name, email: email, password: password)
                phase = .verification
            case .forgot:
                try await api.forgotPassword(email: email)
                accountMode = .reset
                notice = "Enter the six-digit code from your email and choose a new password."
            case .reset:
                try Self.validatePassword(password)
                guard otp.count == 6, otp.allSatisfy(\.isNumber) else { throw AuthFailure.invalidInput("Enter the six-digit code from your email.") }
                try await api.resetPassword(email: email, otp: otp, password: password)
                accountMode = .login
                notice = "Your password is updated. You can now log in."
            }
            return true
        } catch {
            if case AuthFailure.response(_, let message) = error, message.hasPrefix("UNVERIFIED_EMAIL:") {
                phase = .verification
            } else if case AuthFailure.response(_, let message) = error, message.hasPrefix("GOOGLE_AUTH_SETUP_PASSWORD:") {
                accountMode = .reset
                notice = "Use the code sent to your email to set a password for your Google account."
            } else { errorMessage = Self.message(for: error) }
            return false
        }
    }

    static func validatePassword(_ password: String) throws {
        guard (8...128).contains(password.count) else { throw AuthFailure.invalidInput("Use a password between 8 and 128 characters.") }
    }

    func signInWithGoogle() async {
        guard !isWorking else { return }
        isWorking = true
        errorMessage = nil
        googleSignInStatus = "Opening Google…"
        defer {
            isWorking = false
            googleSignInStatus = nil
        }
        do {
            try await api.nativeGoogleAvailable()
            let grant = try await google.signIn()
            googleSignInStatus = "Finishing Google sign-in…"
            try accept(try await api.nativeGoogle(code: grant.code, verifier: grant.verifier))
            phase = .signedIn
            await loadRoom()
        } catch AuthFailure.cancelled { }
        catch { errorMessage = Self.message(for: error) }
    }

    private func accept(_ response: AuthSession) throws {
        guard !response.token.isEmpty else { throw AuthFailure.invalidResponse }
        try store.save(response.token)
        token = response.token
        account = response.user
        personalRoomID = response.defaultRoomId
        roomID = personalRoomID
    }

    func updateProfileName(_ name: String) async throws {
        let trimmed = name.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, trimmed.count <= 80 else { throw AuthFailure.invalidInput("Use a name between 1 and 80 characters.") }
        guard let activeToken = token, let activeID = account?.id else { throw AuthFailure.invalidInput("Sign in to update your profile.") }
        let updated = try await api.updateProfile(name: trimmed, token: activeToken)
        guard token == activeToken, account?.id == activeID, updated.id == activeID else { throw AuthFailure.cancelled }
        account = updated
    }

    @ObservationIgnored private var profileRefreshedAt: Date?
    @ObservationIgnored private var profileRefreshAccount: String?
    @ObservationIgnored private var refreshingProfile = false
    func refreshProfile(ifOlderThan age: TimeInterval = 0) async {
        guard let activeToken = token, let activeID = account?.id else { return }
        if refreshingProfile { return }
        if age > 0, profileRefreshAccount == activeID, let profileRefreshedAt,
           Date().timeIntervalSince(profileRefreshedAt) < age { return }
        refreshingProfile = true
        defer { refreshingProfile = false }
        do {
            let updated = try await api.me(token: activeToken).user
            guard token == activeToken, account?.id == activeID, updated.id == activeID else { return }
            account = updated
            profileRefreshedAt = Date(); profileRefreshAccount = activeID
        } catch { NativeDiagnostics.failure("Account", "Refresh profile", error: error) }
    }

    func loadRoom() async {
        guard roomID == nil, let token, !isLoadingRoom else { return }
        isLoadingRoom = true
        defer { isLoadingRoom = false }
        do {
            let code = try await api.room(token: token)
            guard self.token == token, roomID == nil else { return }
            personalRoomID = code
            roomID = code
            errorMessage = nil
        }
        catch { errorMessage = Self.message(for: error) }
    }

    func joinRoom(code: String) async throws {
        let code = code.trimmingCharacters(in: .whitespacesAndNewlines)
        guard code.utf8.count == 6, code.utf8.allSatisfy({ (48...57).contains($0) }) else {
            throw AuthFailure.invalidInput("Enter a six-digit room code.")
        }
        guard phase == .signedIn, let token, code != roomID else { return }
        try await api.checkRoom(code: code, token: token)
        try Task.checkCancellation()
        guard phase == .signedIn, self.token == token else { return }
        roomID = code
    }

    func returnToPersonalRoom() async {
        guard phase == .signedIn else { return }
        roomID = personalRoomID
        await loadRoom()
    }

    func resendVerification() async {
        guard !isWorking else { return }
        isWorking = true
        errorMessage = nil
        defer { isWorking = false }
        do { try await api.resendVerification(email: email); notice = "A new verification link has been sent." }
        catch { errorMessage = Self.message(for: error) }
    }

    func signOut() {
        accountPage = nil
        workspaceSection = .home
        do {
            try store.clear()
            token = nil
            account = nil
            roomID = nil
            personalRoomID = nil
            restorationError = nil
            enterAccount()
        } catch { errorMessage = Self.message(for: error) }
    }

    private static func message(for error: Error) -> String {
        if let urlError = error as? URLError {
            if urlError.code == .timedOut { return "The connection timed out. Please try again." }
            if urlError.code == .cancelled { return "The request was cancelled." }
            return "Couldn't connect to SyncBeats. Check your connection and try again."
        }
        return error.localizedDescription
    }
}
