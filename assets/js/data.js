// Mock Vehicles Data (Fallback)
const vehiclesData = [];

// Mock Addons
const addonsData = [
    { id: "a1", name: "Extra Helmet", price: 50, icon: "fa-motorcycle" },
    { id: "a2", name: "Riding Jacket", price: 150, icon: "fa-user-shield" },
    { id: "a3", name: "Gloves", price: 30, icon: "fa-mitten" },
    { id: "a4", name: "Action Camera", price: 300, icon: "fa-video" }
];

// Helper to expose to window for cross-file usage
window.VehiclesData = vehiclesData;
window.AddonsData = addonsData;
