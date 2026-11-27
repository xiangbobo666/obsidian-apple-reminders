import EventKit
import Foundation

// MARK: - Thread-safe stdout JSON emitter

final class JSONOutput: @unchecked Sendable {
    static let shared = JSONOutput()
    private let lock = NSLock()
    private let encoder: JSONEncoder = {
        let enc = JSONEncoder()
        enc.outputFormatting = [.withoutEscapingSlashes]
        return enc
    }()

    func emit(_ dict: [String: Any]) {
        lock.lock()
        defer { lock.unlock() }
        guard let data = try? JSONSerialization.data(withJSONObject: dict, options: [.withoutEscapingSlashes]),
              var line = String(data: data, encoding: .utf8) else {
            return
        }
        line.append("\n")
        if let bytes = line.data(using: .utf8) {
            FileHandle.standardOutput.write(bytes)
        }
    }

    func emitResponse(id: Int, ok: Bool, result: Any? = nil, error: String? = nil) {
        var payload: [String: Any] = ["id": id, "ok": ok]
        if let result = result {
            payload["result"] = result
        }
        if let error = error {
            payload["error"] = error
        }
        emit(payload)
    }

    func emitEvent(_ name: String, data: [String: Any] = [:]) {
        var payload = data
        payload["event"] = name
        emit(payload)
    }
}

// MARK: - ISO8601 Date Helpers

final class DateCodec: @unchecked Sendable {
    static let shared = DateCodec()
    private let lock = NSLock()
    private let isoWithFrac: ISO8601DateFormatter = {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return f
    }()
    private let isoBasic: ISO8601DateFormatter = {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime]
        return f
    }()

    func format(_ date: Date?) -> Any {
        guard let date = date else { return NSNull() }
        lock.lock()
        defer { lock.unlock() }
        return isoBasic.string(from: date)
    }

    func parse(_ str: String?) -> Date? {
        guard let str = str, !str.isEmpty else { return nil }
        lock.lock()
        defer { lock.unlock() }
        if let d = isoWithFrac.date(from: str) { return d }
        if let d = isoBasic.date(from: str) { return d }
        return nil
    }
}

// MARK: - EventKit Service

final class RemindersService: @unchecked Sendable {
    private let store = EKEventStore()
    private let workQueue = DispatchQueue(label: "local.obsidian.reminders.work")
    private var debounceWorkItem: DispatchWorkItem?
    private var observerInstalled = false
    private var isAuthorized = false

    func start() {
        let status = EKEventStore.authorizationStatus(for: .reminder)
        if status == .fullAccess {
            handleAuthorized(true, errorMessage: nil)
        } else {
            store.requestFullAccessToReminders { [weak self] granted, error in
                self?.handleAuthorized(granted, errorMessage: error?.localizedDescription)
            }
        }
    }

    private func handleAuthorized(_ granted: Bool, errorMessage: String?) {
        workQueue.async { [weak self] in
            guard let self = self else { return }
            self.isAuthorized = granted
            if granted {
                self.installStoreObserver()
            }
            let defaultList = granted ? self.store.defaultCalendarForNewReminders() : nil
            var eventData: [String: Any] = [
                "authorized": granted,
                "authStatus": self.authStatusString(EKEventStore.authorizationStatus(for: .reminder))
            ]
            if let defaultList = defaultList {
                eventData["defaultListId"] = defaultList.calendarIdentifier
                eventData["defaultListTitle"] = defaultList.title
            }
            if let errorMessage = errorMessage {
                eventData["error"] = errorMessage
            }
            JSONOutput.shared.emitEvent("ready", data: eventData)
        }
    }

    private func installStoreObserver() {
        guard !observerInstalled else { return }
        observerInstalled = true
        DispatchQueue.main.async { [weak self] in
            guard let self = self else { return }
            NotificationCenter.default.addObserver(
                forName: .EKEventStoreChanged,
                object: self.store,
                queue: nil
            ) { [weak self] _ in
                self?.scheduleStoreChangedEvent()
            }
        }
    }

    private func scheduleStoreChangedEvent() {
        workQueue.async { [weak self] in
            guard let self = self else { return }
            self.debounceWorkItem?.cancel()
            let item = DispatchWorkItem { [weak self] in
                guard let self = self else { return }
                self.store.refreshSourcesIfNecessary()
                JSONOutput.shared.emitEvent("storeChanged", data: [
                    "timestamp": DateCodec.shared.format(Date())
                ])
            }
            self.debounceWorkItem = item
            self.workQueue.asyncAfter(deadline: .now() + 0.3, execute: item)
        }
    }

    private func authStatusString(_ status: EKAuthorizationStatus) -> String {
        switch status {
        case .notDetermined: return "notDetermined"
        case .restricted: return "restricted"
        case .denied: return "denied"
        case .fullAccess: return "fullAccess"
        case .writeOnly: return "writeOnly"
        @unknown default: return "unknown"
        }
    }

    // MARK: - Command Dispatch

    func handleCommand(_ json: [String: Any]) {
        guard let id = json["id"] as? Int,
              let cmd = json["cmd"] as? String else {
            return
        }
        let payload = (json["payload"] as? [String: Any]) ?? [:]

        workQueue.async { [weak self] in
            guard let self = self else { return }
            switch cmd {
            case "ping":
                let status = EKEventStore.authorizationStatus(for: .reminder)
                if status == .notDetermined {
                    self.store.requestFullAccessToReminders { [weak self] granted, err in
                        self?.handleAuthorized(granted, errorMessage: err?.localizedDescription)
                        let newStatus = EKEventStore.authorizationStatus(for: .reminder)
                        var res: [String: Any] = [
                            "authorized": granted,
                            "authStatus": self?.authStatusString(newStatus) ?? "unknown"
                        ]
                        if granted, let def = self?.store.defaultCalendarForNewReminders() {
                            res["defaultListId"] = def.calendarIdentifier
                            res["defaultListTitle"] = def.title
                        }
                        JSONOutput.shared.emitResponse(id: id, ok: true, result: res)
                    }
                    return
                }
                self.isAuthorized = (status == .fullAccess)
                if self.isAuthorized {
                    self.installStoreObserver()
                }
                var res: [String: Any] = [
                    "authorized": self.isAuthorized,
                    "authStatus": self.authStatusString(status)
                ]
                if self.isAuthorized, let def = self.store.defaultCalendarForNewReminders() {
                    res["defaultListId"] = def.calendarIdentifier
                    res["defaultListTitle"] = def.title
                }
                JSONOutput.shared.emitResponse(id: id, ok: true, result: res)

            case "refresh":
                if self.ensureAuthorized(id: id) {
                    self.store.refreshSourcesIfNecessary()
                    JSONOutput.shared.emitResponse(id: id, ok: true, result: ["refreshed": true])
                }

            case "lists":
                if self.ensureAuthorized(id: id) {
                    self.cmdLists(id: id)
                }

            case "create":
                if self.ensureAuthorized(id: id) {
                    self.cmdCreate(id: id, payload: payload)
                }

            case "update":
                if self.ensureAuthorized(id: id) {
                    self.cmdUpdate(id: id, payload: payload)
                }

            case "delete":
                if self.ensureAuthorized(id: id) {
                    self.cmdDelete(id: id, payload: payload)
                }

            case "fetchByIds":
                if self.ensureAuthorized(id: id) {
                    self.cmdFetchByIds(id: id, payload: payload)
                }

            default:
                JSONOutput.shared.emitResponse(id: id, ok: false, error: "Unknown command: \(cmd)")
            }
        }
    }

    private func ensureAuthorized(id: Int) -> Bool {
        let status = EKEventStore.authorizationStatus(for: .reminder)
        if status == .fullAccess {
            if !isAuthorized {
                isAuthorized = true
                installStoreObserver()
            }
            return true
        }
        JSONOutput.shared.emitResponse(
            id: id,
            ok: false,
            error: "Reminders permission not granted (status: \(authStatusString(status)))"
        )
        return false
    }

    private func cmdLists(id: Int) {
        let defaultId = store.defaultCalendarForNewReminders()?.calendarIdentifier
        let calendars = store.calendars(for: .reminder)
        let listArray: [[String: Any]] = calendars.map { cal in
            [
                "id": cal.calendarIdentifier,
                "title": cal.title,
                "isDefault": cal.calendarIdentifier == defaultId,
                "allowsModify": cal.allowsContentModifications
            ]
        }
        JSONOutput.shared.emitResponse(id: id, ok: true, result: ["lists": listArray])
    }

    private func resolveCalendar(listId: String?) -> EKCalendar? {
        if let listId = listId, !listId.isEmpty {
            if let cal = store.calendar(withIdentifier: listId) {
                return cal
            }
            // Fallback match by title
            if let byTitle = store.calendars(for: .reminder).first(where: { $0.title == listId }) {
                return byTitle
            }
        }
        return store.defaultCalendarForNewReminders() ?? store.calendars(for: .reminder).first
    }

    private func findReminder(externalId: String?, calendarItemId: String?) -> EKReminder? {
        if let extId = externalId, !extId.isEmpty {
            let items = store.calendarItems(withExternalIdentifier: extId)
            if let rem = items.compactMap({ $0 as? EKReminder }).first {
                return rem
            }
        }
        if let itemId = calendarItemId, !itemId.isEmpty {
            if let rem = store.calendarItem(withIdentifier: itemId) as? EKReminder {
                return rem
            }
        }
        return nil
    }

    private func applyRemindAt(to reminder: EKReminder, remindAtStr: String?, hasTime: Bool) {
        // Clear existing alarms first
        if let existingAlarms = reminder.alarms {
            for alarm in existingAlarms {
                reminder.removeAlarm(alarm)
            }
        }

        guard let date = DateCodec.shared.parse(remindAtStr) else {
            reminder.dueDateComponents = nil
            return
        }

        let cal = Calendar.current
        if hasTime {
            var comps = cal.dateComponents([.era, .year, .month, .day, .hour, .minute, .second], from: date)
            comps.timeZone = TimeZone.current
            reminder.dueDateComponents = comps
            reminder.addAlarm(EKAlarm(absoluteDate: date))
        } else {
            let comps = cal.dateComponents([.era, .year, .month, .day], from: date)
            reminder.dueDateComponents = comps
        }
    }

    private func extractRemindAt(from reminder: EKReminder) -> (date: Date?, hasTime: Bool) {
        let cal = Calendar.current
        if let comps = reminder.dueDateComponents, comps.year != nil, comps.month != nil, comps.day != nil {
            if comps.hour != nil, comps.minute != nil {
                var full = comps
                if full.timeZone == nil {
                    full.timeZone = TimeZone.current
                }
                if let date = cal.date(from: full) {
                    return (date, true)
                }
            }
            // Date-only dueDateComponents; check if there is an explicit absolute alarm
            if let alarmDate = reminder.alarms?.compactMap({ $0.absoluteDate }).sorted().first {
                return (alarmDate, true)
            }
            if let date = cal.date(from: comps) {
                return (date, false)
            }
        }
        if let alarmDate = reminder.alarms?.compactMap({ $0.absoluteDate }).sorted().first {
            return (alarmDate, true)
        }
        return (nil, false)
    }

    private func serializeReminder(_ rem: EKReminder) -> [String: Any] {
        let (remindDate, hasTime) = extractRemindAt(from: rem)
        return [
            "externalId": rem.calendarItemExternalIdentifier ?? "",
            "calendarItemId": rem.calendarItemIdentifier,
            "listId": rem.calendar?.calendarIdentifier ?? "",
            "listTitle": rem.calendar?.title ?? "",
            "title": rem.title ?? "",
            "notes": rem.notes ?? "",
            "remindAt": DateCodec.shared.format(remindDate),
            "remindHasTime": hasTime,
            "completed": rem.isCompleted,
            "completionDate": DateCodec.shared.format(rem.completionDate),
            "creationDate": DateCodec.shared.format(rem.creationDate),
            "lastModifiedDate": DateCodec.shared.format(rem.lastModifiedDate)
        ]
    }

    private func cmdCreate(id: Int, payload: [String: Any]) {
        guard let title = payload["title"] as? String, !title.isEmpty else {
            JSONOutput.shared.emitResponse(id: id, ok: false, error: "Title is required")
            return
        }
        guard let calendar = resolveCalendar(listId: payload["listId"] as? String) else {
            JSONOutput.shared.emitResponse(id: id, ok: false, error: "No writable Reminder list available")
            return
        }

        let rem = EKReminder(eventStore: store)
        rem.calendar = calendar
        rem.title = title

        if let notes = payload["notes"] as? String, !notes.isEmpty {
            rem.notes = notes
        }

        let hasTime = (payload["remindHasTime"] as? Bool) ?? true
        applyRemindAt(to: rem, remindAtStr: payload["remindAt"] as? String, hasTime: hasTime)

        if let completed = payload["completed"] as? Bool {
            rem.isCompleted = completed
            if completed, let compDate = DateCodec.shared.parse(payload["completionDate"] as? String) {
                rem.completionDate = compDate
            }
        }

        do {
            try store.save(rem, commit: true)
            JSONOutput.shared.emitResponse(id: id, ok: true, result: serializeReminder(rem))
        } catch {
            JSONOutput.shared.emitResponse(id: id, ok: false, error: "Failed to create reminder: \(error.localizedDescription)")
        }
    }

    private func cmdUpdate(id: Int, payload: [String: Any]) {
        let externalId = payload["externalId"] as? String
        let calendarItemId = payload["calendarItemId"] as? String
        guard let rem = findReminder(externalId: externalId, calendarItemId: calendarItemId) else {
            JSONOutput.shared.emitResponse(id: id, ok: false, error: "Reminder not found")
            return
        }

        if let title = payload["title"] as? String {
            rem.title = title
        }
        if let listId = payload["listId"] as? String, !listId.isEmpty,
           let targetCal = resolveCalendar(listId: listId),
           targetCal.calendarIdentifier != rem.calendar?.calendarIdentifier {
            rem.calendar = targetCal
        }
        if (payload["updateNotes"] as? Bool) == true {
            if let notes = payload["notes"] as? String {
                rem.notes = notes.isEmpty ? nil : notes
            }
        }
        if payload.keys.contains("remindAt") {
            let hasTime = (payload["remindHasTime"] as? Bool) ?? true
            let remindAtStr = payload["remindAt"] as? String
            applyRemindAt(to: rem, remindAtStr: remindAtStr, hasTime: hasTime)
        }
        if let completed = payload["completed"] as? Bool {
            rem.isCompleted = completed
            if completed {
                if let compDate = DateCodec.shared.parse(payload["completionDate"] as? String) {
                    rem.completionDate = compDate
                } else if rem.completionDate == nil {
                    rem.completionDate = Date()
                }
            } else {
                rem.completionDate = nil
            }
        }

        do {
            try store.save(rem, commit: true)
            JSONOutput.shared.emitResponse(id: id, ok: true, result: serializeReminder(rem))
        } catch {
            JSONOutput.shared.emitResponse(id: id, ok: false, error: "Failed to update reminder: \(error.localizedDescription)")
        }
    }

    private func cmdDelete(id: Int, payload: [String: Any]) {
        let externalId = payload["externalId"] as? String
        let calendarItemId = payload["calendarItemId"] as? String
        guard let rem = findReminder(externalId: externalId, calendarItemId: calendarItemId) else {
            // Already deleted
            JSONOutput.shared.emitResponse(id: id, ok: true, result: ["deleted": true, "alreadyMissing": true])
            return
        }
        do {
            try store.remove(rem, commit: true)
            JSONOutput.shared.emitResponse(id: id, ok: true, result: ["deleted": true])
        } catch {
            JSONOutput.shared.emitResponse(id: id, ok: false, error: "Failed to delete reminder: \(error.localizedDescription)")
        }
    }

    private func cmdFetchByIds(id: Int, payload: [String: Any]) {
        guard let items = payload["items"] as? [[String: Any]] else {
            JSONOutput.shared.emitResponse(id: id, ok: false, error: "items array is required")
            return
        }
        // Reset store cache lightly so we always read fresh changes from Reminders/iCloud
        store.reset()

        var found: [String: Any] = [:]
        var missing: [String] = []

        for entry in items {
            guard let shortId = entry["shortId"] as? String else { continue }
            let externalId = entry["externalId"] as? String
            let calendarItemId = entry["calendarItemId"] as? String
            if let rem = findReminder(externalId: externalId, calendarItemId: calendarItemId) {
                found[shortId] = serializeReminder(rem)
            } else {
                missing.append(shortId)
            }
        }

        JSONOutput.shared.emitResponse(id: id, ok: true, result: [
            "found": found,
            "missing": missing
        ])
    }
}

// MARK: - Entry Point

@main
struct RemindersHelperApp {
    static func main() {
        let service = RemindersService()
        service.start()

        // Read NDJSON commands from stdin on a dedicated background thread.
        // When parent closes stdin (Obsidian exits or plugin unloads), exit cleanly.
        DispatchQueue.global(qos: .userInitiated).async {
            while let line = readLine(strippingNewline: true) {
                let trimmed = line.trimmingCharacters(in: .whitespacesAndNewlines)
                if trimmed.isEmpty { continue }
                guard let data = trimmed.data(using: .utf8),
                      let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else {
                    JSONOutput.shared.emitEvent("log", data: [
                        "level": "error",
                        "message": "Invalid JSON input"
                    ])
                    continue
                }
                service.handleCommand(obj)
            }
            // stdin reached EOF
            exit(0)
        }

        // Keep main RunLoop alive so EKEventStoreChanged notifications are delivered immediately.
        RunLoop.main.run()
    }
}
