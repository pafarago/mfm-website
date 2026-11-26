<?php
/**
 * Contact form: the [mfm_contact] shortcode, for a Contact page.
 *
 * Name, email, "What's this about?" and a message, with the same spam
 * protection as the feedback form (hidden field, signed time stamp, 5 per hour
 * per address). Every message goes to admin@; the subject starts with
 * "[MFM Contact: <topic>]" so Gmail filters can forward each kind to the right
 * person. Reply-To is the visitor.
 *
 * @package MFM_Docs
 */

defined( 'ABSPATH' ) || exit;

class MFM_Docs_Contact {

	const ACTION   = 'mfm_contact';
	const TO       = 'admin@midlothianfriends.org';
	const MAX_LEN  = 5000;
	const PER_HOUR = 5;

	/** Choice value => [ label on the form, tag in the email subject ]. */
	const TOPICS = [
		'zoom'    => [ 'Request the Zoom link', 'Zoom link' ],
		'general' => [ 'General question', 'General question' ],
		'website' => [ 'Website or Handbook', 'Website' ],
		'other'   => [ 'Something else', 'Other' ],
	];

	public static function init(): void {
		add_shortcode( 'mfm_contact', [ __CLASS__, 'render' ] );
		add_action( 'admin_post_nopriv_' . self::ACTION, [ __CLASS__, 'handle' ] );
		add_action( 'admin_post_' . self::ACTION, [ __CLASS__, 'handle' ] );
	}

	/** The form, or the thank-you note after sending. */
	public static function render(): string {
		$page   = get_permalink() ?: home_url( '/' );
		$state  = isset( $_GET['mfm_contact'] ) ? sanitize_key( (string) $_GET['mfm_contact'] ) : '';
		$cancel = MFM_Docs_Feedback::safe_back( '', wp_make_link_relative( $page ) );

		ob_start();
		echo '<div class="mfm-docs mfm-docs--contact" id="mfm-contact">';

		if ( 'sent' === $state ) {
			echo '<p class="mfm-docs__notice mfm-docs__notice--ok">' . esc_html__( 'Thank you. Your message has been sent, and someone from the meeting will reply by email.', 'mfm-docs' ) . '</p>';
			printf( '<p><a class="mfm-docs__back" href="%s">← %s</a></p>', esc_url( home_url( '/' ) ), esc_html__( 'Return to Home page', 'mfm-docs' ) );
			echo '</div>';
			return (string) ob_get_clean();
		}

		$errors = [
			'name'    => __( 'Please give your name.', 'mfm-docs' ),
			'email'   => __( 'Please give an email address we can reply to.', 'mfm-docs' ),
			'empty'   => __( 'Please write a message before sending.', 'mfm-docs' ),
			'busy'    => __( 'Too many messages were sent from here in the last hour. Please try again later.', 'mfm-docs' ),
			'expired' => __( 'The form had been open too long, or was sent too quickly. Please try again.', 'mfm-docs' ),
			'mail'    => __( 'Sorry, the message could not be sent just now. Please try again later.', 'mfm-docs' ),
		];
		if ( isset( $errors[ $state ] ) ) {
			echo '<p class="mfm-docs__notice mfm-docs__notice--error" role="alert">' . esc_html( $errors[ $state ] ) . '</p>';
		}
		$topic = isset( $_GET['topic'] ) ? sanitize_key( (string) $_GET['topic'] ) : '';
		?>
		<form class="mfm-docs__form" method="post" action="<?php echo esc_url( admin_url( 'admin-post.php' ) ); ?>">
			<input type="hidden" name="action" value="<?php echo esc_attr( self::ACTION ); ?>">
			<input type="hidden" name="ct_page" value="<?php echo esc_attr( $page ); ?>">
			<input type="hidden" name="t" value="<?php echo esc_attr( MFM_Docs_Feedback::stamp() ); ?>">
			<?php wp_nonce_field( self::ACTION, '_mfmnonce' ); ?>
			<p class="mfm-docs__hp" aria-hidden="true">
				<label>Leave this empty <input type="text" name="website" value="" tabindex="-1" autocomplete="off"></label>
			</p>
			<p>
				<label for="mfm-ct-name"><?php esc_html_e( 'Your name', 'mfm-docs' ); ?></label>
				<input id="mfm-ct-name" type="text" name="ct_name" maxlength="100" autocomplete="name" required>
			</p>
			<p>
				<label for="mfm-ct-email"><?php esc_html_e( 'Your email', 'mfm-docs' ); ?></label>
				<input id="mfm-ct-email" type="email" name="ct_email" maxlength="200" autocomplete="email" required>
			</p>
			<p>
				<label for="mfm-ct-topic"><?php esc_html_e( 'What’s this about?', 'mfm-docs' ); ?></label>
				<select id="mfm-ct-topic" name="ct_topic">
					<?php foreach ( self::TOPICS as $value => $t ) : ?>
						<option value="<?php echo esc_attr( $value ); ?>"<?php selected( $topic, $value ); ?>><?php echo esc_html( $t[0] ); ?></option>
					<?php endforeach; ?>
				</select>
			</p>
			<p>
				<label for="mfm-ct-message"><?php esc_html_e( 'Message (optional for a Zoom link request)', 'mfm-docs' ); ?></label>
				<textarea id="mfm-ct-message" name="ct_message" rows="7" maxlength="<?php echo (int) self::MAX_LEN; ?>"></textarea>
			</p>
			<p class="mfm-docs__form-actions">
				<button type="submit" class="mfm-docs__button"><?php esc_html_e( 'Send', 'mfm-docs' ); ?></button>
				<a class="mfm-docs__back" href="<?php echo esc_url( $cancel ); ?>"><?php esc_html_e( 'Cancel', 'mfm-docs' ); ?></a>
			</p>
		</form>
		<?php
		echo '</div>';
		return (string) ob_get_clean();
	}

	/** Process a submitted form, then send the visitor back to the page with the result. */
	public static function handle(): void {
		$page = wp_validate_redirect( esc_url_raw( wp_unslash( (string) ( $_POST['ct_page'] ?? '' ) ) ), home_url( '/' ) ) ?: home_url( '/' );
		$topic = sanitize_key( (string) ( $_POST['ct_topic'] ?? '' ) );
		if ( ! isset( self::TOPICS[ $topic ] ) ) {
			$topic = 'other';
		}
		$go = static function ( string $result ) use ( $page, $topic ): void {
			$args = [ 'mfm_contact' => $result ];
			if ( 'sent' !== $result ) {
				$args['topic'] = $topic;
			}
			wp_safe_redirect( add_query_arg( $args, $page ) . '#mfm-contact' );
			exit;
		};

		$nonce_ok = wp_verify_nonce( (string) ( $_POST['_mfmnonce'] ?? '' ), self::ACTION );
		if ( ! $nonce_ok || ! MFM_Docs_Feedback::stamp_ok( (string) ( $_POST['t'] ?? '' ) ) ) {
			$go( 'expired' );
		}
		if ( '' !== trim( (string) ( $_POST['website'] ?? '' ) ) ) {
			$go( 'sent' );   // a robot filled in the hidden field
		}

		$name    = sanitize_text_field( wp_unslash( (string) ( $_POST['ct_name'] ?? '' ) ) );
		$email   = sanitize_email( wp_unslash( (string) ( $_POST['ct_email'] ?? '' ) ) );
		$message = trim( sanitize_textarea_field( wp_unslash( (string) ( $_POST['ct_message'] ?? '' ) ) ) );

		if ( '' === $name ) {
			$go( 'name' );
		}
		if ( ! is_email( $email ) ) {
			$go( 'email' );
		}
		if ( '' === $message && 'zoom' !== $topic ) {
			$go( 'empty' );
		}

		$key   = 'mfm_docs_ct_' . md5( (string) ( $_SERVER['REMOTE_ADDR'] ?? '' ) );
		$count = (int) get_transient( $key );
		if ( $count >= self::PER_HOUR ) {
			$go( 'busy' );
		}
		set_transient( $key, $count + 1, HOUR_IN_SECONDS );

		$tag     = self::TOPICS[ $topic ][1];
		$subject = sprintf( '[MFM Contact: %s] %s', $tag, $name );
		$body    = sprintf(
			"%s\n\n-- \nTopic: %s\nFrom: %s\nEmail: %s\nPage: %s\nSent: %s\n",
			'' !== $message ? mb_substr( $message, 0, self::MAX_LEN ) : '(no message)',
			self::TOPICS[ $topic ][0],
			$name,
			$email,
			$page,
			wp_date( 'D j M Y, g:i a' )
		);
		$headers = [ 'Reply-To: ' . str_replace( [ '"', "\r", "\n", '<', '>' ], '', $name ) . ' <' . $email . '>' ];

		if ( ! wp_mail( self::TO, $subject, $body, $headers ) ) {
			MFM_Docs_Log::error( 'Contact form message (' . $tag . ') could not be sent.' );
			$go( 'mail' );
		}
		MFM_Docs_Log::info( 'Contact form message sent (' . $tag . ').' );
		$go( 'sent' );
	}
}
