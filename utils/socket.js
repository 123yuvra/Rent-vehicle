const socketIo = require('socket.io');

let io = null;

/**
 * Initialize Socket.io for the unified server
 * @param {import('http').Server} server 
 */
function init(server) {
    io = socketIo(server, {
        cors: {
            origin: "*",
            methods: ["GET", "POST"]
        }
    });

    io.on('connection', (socket) => {
        socket.on('join_user_room', (userId) => {
            if (userId) {
                const roomName = `user_${userId}`;
                socket.join(roomName);
            }
        });

        socket.on('join_admin_room', () => {
            socket.join('admins');
        });
    });

    return io;
}

/**
 * Emit a notification to a specific user
 * @param {number} userId 
 * @param {object} notification 
 */
function emitToUser(userId, notification) {
    if (io) {
        io.to(`user_${userId}`).emit('new_notification', notification);
    }
}

/**
 * Emit a notification to all admins
 * @param {object} notification 
 */
function emitToAdmins(notification) {
    if (io) {
        io.to('admins').emit('new_notification', notification);
    }
}

module.exports = {
    init,
    emitToUser,
    emitToAdmins,
    getIo: () => io
};
