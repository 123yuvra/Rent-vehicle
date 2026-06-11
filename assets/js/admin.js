// assets/js/admin.js

document.addEventListener('DOMContentLoaded', () => {
    // 1. Dashboard Stats
    if(document.getElementById('admin-stats-total-users')) {
        renderAdminStats();
    }

    // 2. Manage Vehicles Table
    if(document.getElementById('admin-vehicles-table')) {
        renderAdminVehicles();
        initVehicleActions();
    }

    // 3. Manage Bookings Table
    if(document.getElementById('admin-bookings-table')) {
        renderAdminBookings();
        initBookingActions();
    }

    // 4. Manage Users Table
    if(document.getElementById('admin-users-table')) {
        renderAdminUsers();
        initUserActions();
    }
});

// --- Dashboard ---
function renderAdminStats() {
    document.getElementById('admin-stats-total-users').textContent = window.AdminStats.totalUsers;
    document.getElementById('admin-stats-total-vehicles').textContent = window.AdminStats.totalVehicles;
    document.getElementById('admin-stats-monthly-revenue').textContent = window.AdminStats.monthlyRevenue;
    document.getElementById('admin-stats-pending-bookings').textContent = window.AdminStats.pendingBookings;
}

// --- Manage Vehicles ---
function renderAdminVehicles() {
    const tbody = document.querySelector('#admin-vehicles-table tbody');
    if(!tbody) return;

    let html = '';
    window.VehiclesData.forEach(v => {
        let statusBadge = v.status === 'Available' ? 'badge-light-success' : (v.status === 'Sold Out' ? 'badge-light-danger' : 'badge-light-warning');
        
        html += `
            <tr>
                <td>#V${v.id}</td>
                <td><img src="${v.image}" alt="${v.name}" style="width: 50px; height: 35px; object-fit: cover; border-radius: 4px;"></td>
                <td><strong>${v.name}</strong><br><small class="text-muted">${v.brand}</small></td>
                <td>${v.type}</td>
                <td>MH12 AB ${1000 + v.id}</td>
                <td>₹${v.daily_rate}</td>
                <td><span class="badge ${statusBadge}">${v.status}</span></td>
                <td>
                    <button class="btn btn-sm btn-icon btn-light-primary edit-vehicle-btn" data-id="${v.id}"><i class="fas fa-edit text-primary"></i></button>
                    <button class="btn btn-sm btn-icon btn-light-danger delete-vehicle-btn" data-id="${v.id}"><i class="fas fa-trash text-danger"></i></button>
                </td>
            </tr>
        `;
    });
    tbody.innerHTML = html;
}

function initVehicleActions() {
    document.querySelectorAll('.delete-vehicle-btn').forEach(btn => {
        btn.addEventListener('click', (e) => {
            const id = e.currentTarget.getAttribute('data-id');
            if(confirm(`Are you sure you want to delete vehicle #V${id}?`)) {
                e.currentTarget.closest('tr').remove();
                // In real app, make API call
            }
        });
    });

    document.querySelectorAll('.edit-vehicle-btn').forEach(btn => {
        btn.addEventListener('click', (e) => {
           alert("Opening edit modal for vehicle (Mock)");
        });
    });
}

// --- Manage Bookings ---
function renderAdminBookings() {
    const tbody = document.querySelector('#admin-bookings-table tbody');
    if(!tbody) return;

    let html = '';
    window.MockBookings.forEach(b => {
        let statusBadge = 'badge-light-warning';
        if(b.status === 'Confirmed') statusBadge = 'badge-light-primary';
        if(b.status === 'Completed') statusBadge = 'badge-light-success';

        html += `
            <tr>
                <td>${b.id}</td>
                <td>${b.user}</td>
                <td>${b.vehicle}</td>
                <td>${b.duration}</td>
                <td>${b.amount}</td>
                <td><span class="badge ${b.payment === 'Paid' ? 'badge-light-success' : 'badge-light-danger'}">${b.payment}</span></td>
                <td><span class="badge ${statusBadge}">${b.status}</span></td>
                <td>
                    <div class="dropdown">
                        <button class="btn btn-sm btn-outline-secondary dropdown-toggle" type="button" data-bs-toggle="dropdown">Actions</button>
                        <ul class="dropdown-menu dropdown-menu-dark">
                            <li><a class="dropdown-item text-success approve-btn" href="#" data-id="${b.id}">Verify & Approve</a></li>
                            <li><a class="dropdown-item text-danger reject-btn" href="#" data-id="${b.id}">Reject</a></li>
                            <li><hr class="dropdown-divider"></li>
                            <li><a class="dropdown-item view-btn" href="#" data-id="${b.id}">View Details</a></li>
                        </ul>
                    </div>
                </td>
            </tr>
        `;
    });
    tbody.innerHTML = html;
}

function initBookingActions() {
    document.querySelectorAll('.approve-btn').forEach(btn => {
        btn.addEventListener('click', (e) => {
            e.preventDefault();
            const tr = e.currentTarget.closest('tr');
            tr.querySelector('td:nth-child(7)').innerHTML = '<span class="badge badge-light-primary">Confirmed</span>';
        });
    });
    
     document.querySelectorAll('.reject-btn').forEach(btn => {
        btn.addEventListener('click', (e) => {
            e.preventDefault();
            const tr = e.currentTarget.closest('tr');
            tr.querySelector('td:nth-child(7)').innerHTML = '<span class="badge badge-light-danger">Rejected</span>';
        });
    });
}

// --- Manage Users ---
// Mock Users Data
const mockUsers = [
    { id: 1, name: "Rahul Sharma", email: "rahul@example.com", phone: "+91 9876543210", kyc: "Verified", rides: 5, status: "Active" },
    { id: 2, name: "Priya Singh", email: "priya@example.com", phone: "+91 8765432109", kyc: "Pending", rides: 0, status: "Active" },
    { id: 3, name: "Amit Kumar", email: "amit@example.com", phone: "+91 7654321098", kyc: "Rejected", rides: 2, status: "Blocked" }
];

function renderAdminUsers() {
    const tbody = document.querySelector('#admin-users-table tbody');
    if(!tbody) return;

    let html = '';
    mockUsers.forEach(u => {
        let kycBadge = u.kyc === 'Verified' ? 'badge-light-success' : (u.kyc === 'Pending' ? 'badge-light-warning' : 'badge-light-danger');
        let statusBtn = u.status === 'Active' ? `<button class="btn btn-sm btn-outline-danger block-btn">Block</button>` : `<button class="btn btn-sm btn-outline-success unblock-btn">Unblock</button>`;

        html += `
            <tr>
                <td>
                    <div class="d-flex align-items-center">
                        <div class="symbol symbol-40px me-3">
                            <span class="symbol-label bg-light-primary text-primary fs-5 fw-bolder">${u.name.charAt(0)}</span>
                        </div>
                        <div class="d-flex flex-column">
                            <span class="text-white fw-bold mb-1 fs-6">${u.name}</span>
                            <span class="text-muted fw-bold d-block fs-7">${u.email}</span>
                        </div>
                    </div>
                </td>
                <td>${u.phone}</td>
                <td><span class="badge ${kycBadge}">${u.kyc}</span></td>
                <td>${u.rides}</td>
                <td>${statusBtn}</td>
            </tr>
        `;
    });
    tbody.innerHTML = html;
}

function initUserActions() {
    document.querySelectorAll('.block-btn').forEach(btn => {
        btn.addEventListener('click', (e) => {
           e.currentTarget.className = 'btn btn-sm btn-outline-success unblock-btn';
           e.currentTarget.textContent = 'Unblock';
        });
    });
}
