@preconcurrency import MapLibre
import LeveretCore
import SwiftUI
import UIKit

/// A MapLibre map of one route in the Heath style, without rotation or pitch.
///
/// The route and the marks go into the `leveret-route` and `leveret-marks` sources of the style after the style loads.
/// With a pack, the camera centre stays inside the pack bounds and the zoom stays at 8 or more, so MapLibre asks
/// for no tile outside the pack.
struct LeveretMapView: UIViewRepresentable {
    let style: ResolvedMapStyle
    let points: [GeoPoint]
    var tones: [MapRouteTone] = []

    /// The space around the route when the map fits it.
    private static let padding: CGFloat = 24

    func makeCoordinator() -> Coordinator { Coordinator() }

    func makeUIView(context: Context) -> MLNMapView {
        let view = MLNMapView(frame: .zero, styleURL: style.url)
        view.logoView.isHidden = true
        view.attributionButton.isHidden = true
        view.compassView.isHidden = true
        view.allowsRotating = false
        view.allowsTilting = false
        view.showsScale = false
        view.maximumZoomLevel = 18
        view.delegate = context.coordinator
        context.coordinator.update(self, view: view)
        return view
    }

    func updateUIView(_ view: MLNMapView, context: Context) {
        if view.styleURL != style.url { view.styleURL = style.url }
        context.coordinator.update(self, view: view)
    }

    /// The delegate of the map: it feeds the overlay sources and keeps the camera inside a pack.
    @MainActor
    final class Coordinator: NSObject, @preconcurrency MLNMapViewDelegate {
        private var points: [GeoPoint] = []
        private var tones: [MapRouteTone] = []
        private var packBounds: GeoBounds?
        private var fitted = false

        func update(_ map: LeveretMapView, view: MLNMapView) {
            let routeChanged = map.points != points || map.tones != tones
            points = map.points
            tones = map.tones
            packBounds = map.style.packBounds
            view.minimumZoomLevel = packBounds == nil ? 0 : Double(OfflineMaps.zoomLevels.lowerBound)
            guard routeChanged, let style = view.style else { return }
            feed(style)
            fit(view)
        }

        func mapView(_ mapView: MLNMapView, didFinishLoading style: MLNStyle) {
            feed(style)
        }

        func mapViewDidFinishLoadingMap(_ mapView: MLNMapView) {
            if !fitted { fit(mapView) }
        }

        func mapView(_ mapView: MLNMapView, shouldChangeFrom oldCamera: MLNMapCamera, to newCamera: MLNMapCamera) -> Bool {
            guard let packBounds else { return true }
            let centre = newCamera.centerCoordinate
            return packBounds.contains(GeoPoint(lat: centre.latitude, lon: centre.longitude))
        }

        /// Puts the route lines and the marks into the overlay sources of the style.
        private func feed(_ style: MLNStyle) {
            let encoding = String.Encoding.utf8.rawValue
            if let route = style.source(withIdentifier: "leveret-route") as? MLNShapeSource {
                route.shape = try? MLNShape(data: MapOverlay.routeGeoJSON(points, tones: tones), encoding: encoding)
            }
            if let marks = style.source(withIdentifier: "leveret-marks") as? MLNShapeSource {
                marks.shape = try? MLNShape(data: MapOverlay.marksGeoJSON(points), encoding: encoding)
            }
        }

        /// Fits the route with 24 pt of space on each side. A view without a size waits for the map to load.
        private func fit(_ view: MLNMapView) {
            guard view.bounds.width > 0, view.bounds.height > 0, let box = GeoBounds.around(points, paddingDegrees: 0) else { return }
            let bounds = MLNCoordinateBounds(
                sw: CLLocationCoordinate2D(latitude: box.south, longitude: box.west),
                ne: CLLocationCoordinate2D(latitude: box.north, longitude: box.east)
            )
            let inset = LeveretMapView.padding
            view.setVisibleCoordinateBounds(bounds, edgePadding: UIEdgeInsets(top: inset, left: inset, bottom: inset, right: inset), animated: false, completionHandler: nil)
            fitted = true
        }
    }
}
