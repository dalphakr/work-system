import PhotosUI
import UIKit
import UniformTypeIdentifiers

/// WebKit consumes URLs from the system pickers. No photo-library authorization,
/// workspace command, or JavaScript path to the device filesystem is needed.
@MainActor
final class WorkspacePicker: NSObject, PHPickerViewControllerDelegate, UIDocumentPickerDelegate,
                             UIImagePickerControllerDelegate, UINavigationControllerDelegate,
                             UIAdaptivePresentationControllerDelegate {
    private var completion: (([URL]?) -> Void)?
    private weak var presented: UIViewController?
    private let directory: URL
    private var importTask: Task<Void, Never>?

    init(directory: URL, completion: @escaping ([URL]?) -> Void) {
        self.directory = directory
        self.completion = completion
    }

    func show(_ source: String, multiple: Bool, from host: UIViewController) {
        guard host.view.window != nil, completion != nil else { finish(nil); return }
        if let departing = host.presentedViewController, departing.isBeingDismissed,
           let transition = departing.transitionCoordinator,
           transition.animate(alongsideTransition: nil, completion: { [weak self, weak host] _ in
               guard let self, let host else { return }
               self.show(source, multiple: multiple, from: host)
           }) { return }
        guard host.presentedViewController == nil else { finish(nil); return }
        let controller: UIViewController
        switch source {
        case "files":
            let picker = UIDocumentPickerViewController(forOpeningContentTypes: [.data], asCopy: true)
            picker.allowsMultipleSelection = multiple
            picker.delegate = self
            controller = picker
        case "photos", "images":
            var config = PHPickerConfiguration()
            config.filter = source == "images" ? .images : .any(of: [.images, .videos])
            config.selectionLimit = multiple ? 10 : 1
            config.selection = .ordered
            config.preferredAssetRepresentationMode = source == "images" ? .compatible : .current
            let picker = PHPickerViewController(configuration: config)
            picker.delegate = self
            controller = picker
        case "camera":
            guard UIImagePickerController.isSourceTypeAvailable(.camera) else { finish(nil); return }
            let picker = UIImagePickerController()
            picker.sourceType = .camera
            picker.mediaTypes = [UTType.image.identifier]
            picker.delegate = self
            controller = picker
        default:
            finish(nil)
            return
        }
        presented = controller
        controller.presentationController?.delegate = self
        host.present(controller, animated: true)
    }

    func cancel() {
        importTask?.cancel()
        presented?.dismiss(animated: false)
        finish(nil)
    }

    private func finish(_ urls: [URL]?) {
        // A dismissed picker and a cancelled import may finish together.
        guard let reply = completion else { return }
        completion = nil
        reply(urls)
    }

    func presentationControllerDidDismiss(_ presentationController: UIPresentationController) {
        if importTask == nil { finish(nil) }
    }

    func documentPickerWasCancelled(_ controller: UIDocumentPickerViewController) { finish(nil) }

    func documentPicker(_ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) {
        guard !urls.isEmpty, urls.allSatisfy({ $0.isFileURL && !$0.hasDirectoryPath }) else {
            finish(nil)
            return
        }
        finish(urls)
    }

    func picker(_ picker: PHPickerViewController, didFinishPicking results: [PHPickerResult]) {
        picker.dismiss(animated: true)
        guard !results.isEmpty else { finish(nil); return }
        let directory = directory
        importTask = Task { [weak self] in
            var selected: [URL] = []
            for result in results {
                guard !Task.isCancelled else { return }
                let provider = result.itemProvider
                let type = provider.hasItemConformingToTypeIdentifier(UTType.movie.identifier)
                    ? UTType.movie : UTType.image
                // File representations expire when the provider callback returns. Copy
                // each one inside that callback, without reading a whole video into RAM.
                let selectedFile: URL? = await withCheckedContinuation { continuation in
                    provider.loadFileRepresentation(forTypeIdentifier: type.identifier) { url, _ in
                        guard let url else { continuation.resume(returning: nil); return }
                        do {
                            let folder = directory.appendingPathComponent(UUID().uuidString, isDirectory: true)
                            try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
                            let target = folder.appendingPathComponent(url.lastPathComponent)
                            try FileManager.default.copyItem(at: url, to: target)
                            continuation.resume(returning: target)
                        } catch {
                            continuation.resume(returning: nil)
                        }
                    }
                }
                guard let selectedFile else { self?.finish(nil); return }
                selected.append(selectedFile)
            }
            if !Task.isCancelled { self?.finish(selected) }
        }
    }

    func imagePickerControllerDidCancel(_ picker: UIImagePickerController) {
        picker.dismiss(animated: true)
        finish(nil)
    }

    func imagePickerController(_ picker: UIImagePickerController,
                               didFinishPickingMediaWithInfo info: [UIImagePickerController.InfoKey: Any]) {
        picker.dismiss(animated: true)
        guard let image = info[.originalImage] as? UIImage else { finish(nil); return }
        let folder = directory
        importTask = Task { [weak self] in
            let result = await Task.detached(priority: .userInitiated) { () -> URL? in
                guard let data = image.jpegData(compressionQuality: 1) else { return nil }
                do {
                    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
                    let url = folder.appendingPathComponent(UUID().uuidString).appendingPathExtension("jpg")
                    try data.write(to: url, options: .completeFileProtection)
                    return url
                } catch {
                    return nil
                }
            }.value
            if !Task.isCancelled { self?.finish(result.map { [$0] }) }
        }
    }
}

